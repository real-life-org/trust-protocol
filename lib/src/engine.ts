// engine — the holder's small engine (lib Stage 2, note §4.1–4.4, 4.7).
//
// Modules own their rules as pure transitions and register commands,
// task handlers and duty handlers here, once, at construction; after
// that the registries are frozen. No module has a commit path of its
// own: the engine coordinates snapshot, preparation, check, commit and
// release, and nothing else.
//
// An act runs in four steps (note §4.2), serialized by one in-engine
// queue:
//   1. read the snapshot {state, version} from the store and decode it;
//      raise `when` to state.lastWhen (4.7)
//   2. prepare (async, outside the transaction): crypto, entropy, ports;
//      `prepared` is bound to the version and commitSeq it ran against
//   3. apply (synchronous, pure, on a deep-frozen snapshot), then one CAS
//      commit of state, outbox, duties, the act journal and commitSeq;
//      on `conflict` back to 1 — the queue serializes this engine, CAS
//      catches every other writer — bounded by retry.commitAttempts
//   4. only after the commit: events to subscribers, the result returned
//
// A commit that throws has an unknown outcome: InfraError
// 'unknown-commit-outcome'. The engine then settles before its next
// operation: it re-reads and, if the commit landed (the stored state is
// the one it wrote, or the journal holds the act at its commitSeq),
// releases that commit's events late; otherwise drops them. A repeated
// human act finds its result in the journal (note §4.2).
//
// Choices this file makes where the note leaves them open:
//   - snapshots handed to prepare/apply are always deep-frozen (also in
//     production): a mutating module throws a TypeError, nothing commits
//   - every act reads the store afresh; the engine caches no state
//   - eventId is `<commitSeq>.<index>`: unique per holder, no entropy
//   - the input is bound at the public call: a canonical, deep-frozen JSON
//     copy (undefined object members dropped, anything else non-JSON
//     refused); its hash, every preparation and every apply use that copy
//   - a `when` above lastWhen is a state change and commits; a non-human
//     act whose apply returns the identical state object and nothing else
//     commits nothing only when lastWhen stays too. A human act always
//     commits, because its journal entry is the result. Refusals and
//     journal replays commit nothing, lastWhen included — but for a replay
//     that finds one of its documents past its lifetime or the horizon:
//     that give-up runs first as an operation of its own on the one commit
//     path (resume's CommitOp, its timer carried to the replay's answer)
//   - outbound of an act starts at attempt 1 with nextAttemptAt =
//     when + ceil(backoff(1)); the act names that or the document's send
//     deadline, whichever is first, in nextDueAt (a repeat names its live
//     documents' the same way), so an idle holder's timer reaches the
//     retries, the give-up and the journal's end. An act without documents
//     names no journal deadline: the next resume names the end of its entry
//     (a tick does not); resume() re-emits only items that are due
//     and pauses re-emission while the last step is awaiting-transport
//     (the adapter holds the item) and never re-emits an accepted one. It
//     gives up every non-terminal item except one accepted with `held: true`
//     (Delivery 6140), never by attempt count: at first submission +
//     horizonMs, or earlier at the sender lifetime its type declared
//     (expiresAt, Delivery 7020); nextDueAt is the earliest due
//     re-emission, horizon or lifetime
//   - the holder's give-up is failed(expired-by-adapter-policy), at a
//     lifetime failed(task-expired) (Delivery 6110); a later
//     delivered report is late by that history, whatever the adapter says
//   - replay of a human act returns the journaled events and the outbound
//     of its documents that are not terminal (delivered, failed) and not
//     due for the give-up, at their current attempt; one due for it is
//     given up in a commit of its own first (6115: never handed out again). Idempotency is bounded by the journal's retention:
//     max(P90D, retry.horizonMs), the key-retention of Delivery §7 that
//     bounds effects and their acks, counted from the act's commit and
//     from the last step of each of its documents, whichever is later (a
//     document not yet terminal keeps the act): the act's result stays as
//     long as its documents' completion does; after it the same actId is
//     a new act. The retention runs in holder time (an entry leaves at the
//     tick at or after its end, `when` raised to lastWhen): a clock set
//     ahead by more than the retention ends it early in real time. The
//     bound is one of time, not of count: one entry per human act (its
//     events and document digests, the documents themselves kept beside
//     it), removed by the tick that is due. A replay
//     answers from the journal alone, before any preparation: no key, no
//     entropy, no new document; the time it reads at changes nothing in it
//   - replay(actId, when) is the journal read without the act: in the
//     queue (after the settling of an unsettled commit), on the stored
//     state, committing nothing, lastWhen included; it names which of the
//     act's documents a repeat at max(when, lastWhen) would hand out, and
//     gives none up. unknown-act: no entry under the id (never committed,
//     or past the retention)
//   - KeyProvider, Log and Access rejections inside a preparation become
//     InfraError('key-provider' | 'log' | 'access') with the cause. Known
//     limitation: a provider's argument errors (a module passing a label
//     outside the registry, say) are wrapped the same way, so a module
//     programming error surfaces as an infrastructure error; the original
//     error stays in `cause`
//   - events are deep-frozen before listeners or callers see them; a
//     listener's throw or rejection is dropped
//   - the next state is validated by the codec before every commit; an
//     invalid state is a programming error and throws
//   - receive (receive.ts) is a built-in like tick: a failed disposition
//     commits nothing, lastWhen included (like a refusal); duplicate-known
//     commits only a raised lastWhen; a CAS conflict re-reads and runs the
//     stages again, which re-checks the effect cache at stage 4
//   - an ack is stored sealed (StoredAck: envelope, digest, recipient) in
//     its effect, so every re-send is byte-identical down to the envelope.
//     It stays `sent: false` until a service takes it (report accepted or
//     delivered: `sentBy: 'accepted'`), the adapter reports it failed
//     (`'failed'`), or its horizon passes (effect commit + horizonMs:
//     `'horizon'`, no event: acks have no trias) — Delivery RLTP-DEL-6330.
//     An awaiting-transport report keeps it unsent and records `held`; a
//     held ack is not re-offered by resume (the adapter has it) and stays
//     in pendingTransport. Unsent and not held, it has the outbox's retry
//     schedule: attempt 1 at the receive, re-offered by resume when due
//     (attempt + 1, backoff), counted into nextDueAt. Sent or not, it stays
//     with its effect until the effect expires (RLTP-DEL-6335). A
//     duplicate's re-send carries attempt + 1 and does not move the
//     schedule; it commits the answer it makes due (6330), else nothing
//     beyond lastWhen
//   - custody (Delivery RLTP-DEL-6120 to 6135): pendingTransport(when) is
//     the set the holder keeps for transport — every outbox item neither
//     terminal nor accepted, held ones included, and every unsent ack —
//     each with its deadline (notAfter: the horizon from the first
//     submission, or the type's sender lifetime if earlier) and without
//     those whose deadline has passed at `when`, whether or not a resume
//     has recorded the give-up yet. It answers only after a resume of this
//     engine has completed (a resume that throws withdraws that again), and
//     its entries are issued to this engine: mayHandOver(entry, when)
//     accepts only an entry this engine issued, re-reads the store and says
//     yes only while the engine is open and the entry is still pending
//     there with the same envelope before its deadline. handOver(entry,
//     when, start) is the same check with the deposit's start inside the
//     queue: nothing of this engine runs between the check and the start.
//     A duplicate makes an answer due, stored with the ack (answers,
//     due: kept across a lock): a `resend` entry numbered by it,
//     beside the ack's retries and independent of their state, deadline the
//     effect's retention; the begun hand-over ends it (a commit): it is one
//     hand-over with no retries (Delivery 6330), so a deposit the wire
//     refuses is not tried again — the sender's next redelivery asks anew;
//     a duplicate while one is due is answered by it (the same bytes); a resume that throws, its settling
//     included, withdraws the authority until one completes. The check is
//     this engine's: a second engine over the same store commits through
//     CAS but is not serialized with this one's hand-overs, so one opening
//     per store at a time is the app's to keep (its writer lock). close() ends the
//     engine: every later operation rejects with InfraError('closed'),
//     mayHandOver answers false, and no entry issued before authorizes
//     anything. An operation already running when close() is called
//     completes
//   - outbound of one commit, in order: outbox re-emissions, released
//     acks, new documents
//   - what one resume changes is bounded where one commit of the
//     persistence is (Persistence.capacity; resume-room.ts): what is owed at
//     one moment can be more than one commit carries (the star after one new
//     contact, to everyone). Over the store of one value, which has no such
//     bound, a resume is never divided. The work is asked for in one order:
//     outbox items (a retry, a give-up), duties, sweeps, acks. Once the room
//     is full no further piece of any kind is begun; what was done commits
//     and the resume completes like any other (the transport opens), with
//     `when` as its nextDueAt while work is left. A piece is never cut: an
//     item with its failure handler, a duty with its documents (the one duty
//     that hands over all recognition mappings stops between two of them and
//     stands again for the rest), a star to one recipient, an ack. One always
//     goes, so the resumes that follow end. What is left is what the state
//     says is owed, so a restart, an act or a document between two of them
//     meets a state like any other. What an act between two rounds supersedes
//     (a view, a revision) goes out in its new form alone to those not served
//     yet. A duty opened in one round is owed in the next beside what is left
//     there, and may go before it
//   - a piece larger than one commit carries is set aside: not done and
//     still owed, announced (work.oversized), and left out of "due at once".
//     The resume completes without it and the transport opens. An act or a
//     receipt that has to rewrite the row that grew is still refused
//     (store-capacity), also one about another contact: a relationship holds
//     the ids of the contacts its counterpart's star names. The piece is
//     tried again when a row it rewrites is
//     another one (a commit that changes one names `when`), and after
//     ASIDE_AGAIN. What stands set aside is known to this engine alone; after
//     a restart it is found, and announced, again. A commit refused as over
//     the capacity although the room took it leads to the same end
//     (#within). The opening steps are commits of their own and are not
//     divided: where one of them is refused, the resume goes on without it
//     if the step says so (HolderModule.opening), else it throws
//   - resume runs duties after the outbox, ordered by dueAt (absent: due
//     always, counted as 0), then id. An Applied fulfils the duty and the
//     engine removes it in the same commit; 'not-due' and a refusal keep it
//     without a trace. A duty of a registered kind at another version is
//     announced as duty.unsupported on every resume (a commit of its own),
//     of several that one amount of work takes by the last;
//     a kind no module registers is kept silently. A duty with awaitHead
//     runs only when its handler's awaitHolds says so (none: never). Each
//     planned duty is checked again against the state the duties before it
//     left: still present at the handler's version, due, its awaited head
//     holding; a prepared duty whose data changed since its preparation is
//     deferred to the next resume and prepared afresh there. Its handler's
//     apply re-checks every other state-dependent precondition itself
//     (note §4.2 step 3). nextDueAt comes from the final duty set, the
//     duties created in this resume included: a future dueAt, or `when` for
//     duty work runnable now that did not run; a duty that ran and stayed
//     (not-due, refused) sets no timer while its record is unchanged since
//     that run. A duty whose kind changed since the plan is not run by the
//     planned handler; the next resume dispatches it. New documents of
//     duties count in too. The duties a handler opens are folded into the
//     state before the next handler runs (an id already open is kept), so
//     later handlers' drop rules and dedupe see them; they run on the next
//     resume (the plan is fixed at the snapshot)
//   - every committed operation but resume names the duty work it opened or
//     unblocked as nextDueAt on its result (ActResult, ReceiveResult
//     unique): `when` where a duty that is new, changed, or newly runnable
//     (its awaited head now holding) can run now, else the earliest future
//     dueAt among those; absent where it opened none. It is the app's cue to
//     call resume (or set a timer), as resume's own nextDueAt is. A journal
//     replay of a human act carries none: its duties were announced then
//   - sweeps (Trust 5.4 reconciliation, PR 4b) run in resume after the
//     duties, in registration order, on the state the duties left; their
//     preparations run against resume's snapshot, as the duties' do. A
//     piece whose inputs moved since is skipped and makes `when` the
//     nextDueAt, as does sweep work that became pending during the resume
//     itself (a give-up at the horizon, a duty's change) without having
//     been prepared. Their new documents count into nextDueAt like the
//     duties'. Every other committed operation whose state adds a key to
//     a sweep's `pending` names `when` as its nextDueAt; a sweep that
//     declares the state parts it reads (`reads`) is skipped there when the
//     operation left all of them untouched (by reference)
//   - a verified delivery-ack runs the ack handler registered for the
//     acknowledged item's type in its own transaction; a report never does
//   - a batch of reports (reportBatch) is one commit that leaves the state,
//     and gives the answers and the events, of as many commits of one
//     report each at the same time: `report` is a batch of one
//     (#runReports). By construction only this differs: one commitSeq, under
//     which the events count on; one announcement; and a tick's work that
//     one report makes and a later one undoes is named by no nextDueAt. The `check` hook sees
//     each step as the commit it would have been. A report that throws ends
//     the batch with nothing committed; a refused one (unknown-digest) is an
//     answer like any other. No document, act or listener comes between two
//     reports of a batch
//   - an outbox item that turns failed (a failed report, or the holder's
//     own give-up at the horizon inside resume) runs the failure handler
//     registered for its type in that same transaction, once, at the
//     transition; duties it opens are folded into the state there (so two
//     failures of one resume cannot open one duty twice) and count into
//     nextDueAt like any new duty. A late delivered after failed runs the
//     ack handler as usual, never the failure handler again
//   - the Encounter latch exception (receive.ts TaskRefusal, Refusal):
//     a refusal carrying `latch` commits exactly that state (checked to
//     shrink encounter.challenges and touch nothing else) and the raised
//     lastWhen, with no journal entry, cache entry, ack, outbound or event;
//     the result stays the refusal (receive: failed at stage 9)
//   - a task handler's refusal commits nothing; its TaskDiscarded (an
//     assembly discarded at a resource limit or rejected, Trust 5365/5366)
//     commits its state and nothing else: disposition `discarded` with the
//     reason, no cache entry, no ack, no event
//   - a transition's `renames` (Applied) are followed in the effect cache by
//     the engine after the transition: each stored ack's recipient.contactId
//     that a rename names moves to its new id; the envelope, sealed to the
//     key agreement, is untouched (an ack re-sent is byte-identical)
//   - a module's ownRetries are task types it re-issues itself: resume
//     never re-emits their outbox items (the horizon still gives them up);
//     its keepKeys name own rkids tick must not tombstone though no live
//     tuple carries them. Both trust the registered modules: no ownership
//     of a type or a key is checked (modules are the library's own, not
//     app plug-ins)
//   - a failure handler gets the retry backoff, so a failure can make work
//     due no earlier than its schedule allows
//   - the timer contract: tick does the time-driven work (expiry,
//     retention, the modules' `retain`, and last their `discard`),
//     resume the delivery work (retries,
//     due duties, sweeps, acks). nextDueAt names the earliest of both: on
//     resume, the earliest future deadline of the expiry work (prompt
//     expiresAt, effect expiry, the act journal's, a terminal outbox item's
//     and an address key's retention, every module's `deadlines`), and a
//     time just after its own (TICK_AFTER) while something is over already:
//     its time passed while the holder was closed, or no tick came; on an
//     act or receive, also a deadline the commit newly introduced, and
//     `when` where it made something over at once (the address key of a
//     contact removed). Whether something is over is asked of the tick
//     itself (#tickOwed); where that fails, the operation that asked does
//     not: the host is told to tick, once, and else a day later (#tickAt).
//     The app sets one timer on it and, when it fires, calls tick and then
//     resume, the resume also where the tick failed (README, "The timer")
//     Over a persistence that bounds a commit a tick is cut like a resume
//     (tick-room.ts has the pieces): it lets go what its room takes and
//     names the caller's `when` while something over is left, and the ticks
//     that follow at that time end in the state of an undivided one, unless
//     a piece is set aside (the times they name can be others). Every
//     state between them holds every invariant, and a replay finds the
//     documents of every act kept. What stands is as if the clock were
//     behind for it alone: an act repeated meanwhile is answered from the
//     journal, an acknowledgement is taken while its document stands. A
//     piece larger than one commit carries is set aside and announced as a
//     resume's is, and stays past its time until a change of its rows or a
//     try once a day lets it go: a retired address key in it is accepted
//     until then, a probe in it kept. Once a row of it is another one it is
//     something for a tick to do like any other: the tick whose later piece
//     changed the row names `when`, an act or a receipt too, a resume the
//     time just after its own. A counterpart can bring this about for its
//     own tuples, with a star that lets their relationship grow
//   - after its own retention, tick runs every module's `retain` hook on
//     the result (the trust module drops in-flight star deliveries whose
//     outbox items have all been retained away); the address keys' retention
//     comes last, its live set and keepKeys read on what the hooks left, so
//     a key whose last claim (an act's pin, 8290) left in this tick leaves in
//     the same tick and no passed key deadline outlives it (over a
//     persistence that bounds a commit: the ticks that end a series, and
//     but for a key set aside)
//   - where the tick made address keys tombstones it then runs every
//     module's `released` hook with their rkids, in the same commit: what
//     a module holds about a tuple whose key is gone leaves with the key
//     (the trust module counts the tuple as gone in the recognition
//     register); the hook writes neither the addresses nor the effect cache
//   - without an Access port, EngineOptions.accessFrom (createHolder: the
//     membership module's localAccess) builds one over each preparation's
//     own snapshot, so it describes exactly the state the commit lands on
//   - EngineOptions.check (createHolder's `invariants: true`) runs on every
//     commit after the codec's validation and before the CAS; its throw
//     aborts the operation, nothing commits
//   - tick retains with the key-retention max(P90D, horizonMs): effects
//     with their acks at expiresAt; terminal outbox items once the
//     retention has passed since their last step, unless a kept journal
//     entry names them; an address key not shown for the retention and
//     the own rkid of no tuple that is not deactivated becomes a tombstone —
//     except a member key (a group/… label): an identity context of
//     Identity §6.1 rather than a delivery address of Delivery §5 (one
//     derivation per group, reused whenever the holder is invited to it
//     again), it leaves `addresses` without a tombstone (Delivery 5020)
//   - the gated act (`gated`, EngineOptions.gate) is a built-in like
//     receive: a human act on the one commit path whose one POST the engine
//     starts itself. It is not a command (`act` does not know its names)
//     and no module's def or transition reaches the start of a POST: the
//     clock and the start are an argument `gated` alone passes to #run,
//     not a member of any def or transition. A gated def's `prepare` and
//     `apply`, the clock and the transport's `post` are each read once
//     when the engine is built and bound to the object they came on. The
//     order, for every attempt: read; prepare; read the
//     clock (the time of the decision is never before the end of the
//     preparation, nor before lastWhen); apply; where the act names a POST
//     whose window does not hold at that time, refuse with
//     `outside-window` (nothing commits); CAS. In the branch of the
//     successful CAS and nowhere else, before any listener and with
//     nothing awaited between: the clock read anew, the window, last that
//     the engine is open, then the transport's `post` (the method bound
//     when the engine was built). A window has two ends: at the decision
//     it must hold at the holder's time, which never runs back, and at the
//     clock as read; before the POST at the clock as read then. A clock
//     set back opens nothing. The gate's clock and the `when` of the app's
//     other calls must be one time base: a gated act writes lastWhen. A conflict starts
//     a new attempt of the same call: the prepared answer is dropped, the
//     state read and the answer prepared anew, and the attempt decides at
//     a time that is not before any time an earlier attempt of the call
//     decided at, whatever the clock does meanwhile (a window that had
//     run out for the call stays run out). Past the retry bound, and at
//     a commit of unknown outcome, nothing is sent, and the later settling
//     releases events only. Once close() was called, no commit of the
//     store that belongs to a gated call begins any more: not the act's
//     own, at its first attempt or after a conflict, and not the give-up
//     a repeat runs first for a document past its lifetime. All of them
//     go through one place (#write), which asks before it calls the
//     store. A commit already under way stands, and no POST follows it. A repeat under the same actId answers from the
//     journal, which does not record a send: `sent` is then `unknown`, and
//     nothing is sent; that holds while the journal keeps the act (its
//     retention), after which the same actId is a new act. `started` says
//     that the transport's `post` was called once, not that anything left
//     the device: that is the transport's answer. The answer to the POST is awaited outside the
//     queue. The check is this engine's, as with handOver: one opening per
//     store at a time is the app's to keep
import { jcs, b64uOf } from './core.js'
import { ANSWERS_DUE_MAX, outboxEnvelope, heldOf, triasOf } from './state.js'
import type { ActRecord, Dec, Duty, Effect, HolderState, Millis, OutboxItem, OutboxStep, Prompt, PromptChoice, PromptKind, StoredAck } from './state.js'
import { reportFault } from './ports.js'
import type { Access, CarrierKey, DeliveryReport, KeyProvider, KeyRelease, Log, Outbound, PreTransportReason, Recipient, RetryPolicy, Store, Via } from './ports.js'
import type { Envelope } from './delivery.js'
import type { HolderEvent, JournaledEvent, WorkPiece } from './events.js'
import { CryptoUnavailableError, InfraError } from './results.js'
import type { ActError, ActResult, InfraErrorCode, ReceiveResult, ReplayResult, ReportBatchResult, ResumeResult } from './results.js'
import { randomEntropy } from './entropy.js'
import type { Entropy, PlatformRandom } from './entropy.js'
import { ED_PKCS8, X_PKCS8 } from './keys-seed.js'
import { freezeDeep } from './util-freeze.js'
import { OverCapacity, WriteRefused, oneValue, steppedTo } from './engine-persistence.js'
import type { Candidate, Persistence, PersistenceOf, PreparedWrite, Unsettled } from './engine-persistence.js'
import { ACK_TYPE } from './ack.js'
import { challengeAged } from './encounter.js'
import { findContact } from './trust/state.js'
import { ackOutbound, handlerPrepared, isTaskRefusal, markDelivered, prepareReceive } from './receive.js'
import { isTaskDiscarded, tupleByRkid } from './receive.js'
import type { Alive, Arrival, Channel, LifeEvidence, ReceivePlan, ReceivedDocument, TaskDiscarded, TaskRefusal } from './receive.js'
import type { CommitOp } from './invariants.js'
import { ASIDE_AGAIN, ONE_PIECE, ResumeRoom, budgetOf, differ, moved, pieceKey, rowsIn } from './resume-room.js'
import type { ResumeBudget, Room, RowChange, SetAside } from './resume-room.js'
import { expiry, leaving, without } from './tick-room.js'
import type { Fetched, Transport } from './login/transport.js'
export type { Arrival, Channel, ReceivedDocument, TaskDiscarded, TaskFailure, TaskRefusal } from './receive.js'

// ── types ──────────────────────────────────────────────────────────────

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** An event as a module emits it; the engine adds eventId, commitSeq, actId. */
export type EventDraft = DistributiveOmit<HolderEvent, 'eventId' | 'commitSeq' | 'actId'>
/** A document as a module issues it; the engine sets attempt 1 and files
 *  it in the outbox. `expiresAt`: the sender lifetime its type declares
 *  (Delivery RLTP-DEL-7020), after which resume moves it to
 *  failed(task-expired) and never hands it out again (6110, 6115). */
export type OutboundDraft = Omit<Outbound, 'attempt'> & { expiresAt?: Millis }

/** What a WebCrypto handle must offer; resolved at construction. The
 *  default entropy also needs getRandomValues and randomUUID from it. */
export type CryptoHandle = { subtle: SubtleCrypto } & Partial<PlatformRandom>

/** What a preparation sees. The snapshot is deep-frozen; `release` is the
 *  key release read from its `addresses` (note §3 KeyProvider). */
export interface PrepareCtx {
  readonly snapshot: Readonly<HolderState>
  readonly keys: KeyProvider
  readonly entropy: Entropy
  readonly access?: Access
  readonly log?: Log
  readonly crypto: CryptoHandle
  readonly when: Millis
  readonly release: KeyRelease
}

/** A preparation's value, bound to the store version and commitSeq of the
 *  snapshot it ran against. The commit is CAS on exactly that version, so
 *  a prepared value never lands on any other state. */
export interface Prepared<P = unknown> {
  readonly value: P
  readonly version: string | null
  readonly commitSeq: Dec
}

/** A holder-local identity rename (2100, 2140): stored acks whose
 *  recipient.contactId is one of `from` (for an own rkid in `rkids`, or
 *  any where null) now name `to`. */
export interface IdentityRename { from: string[], to: string, rkids: string[] | null }

/** A transition's outcome: the next state (a new object; the input is
 *  frozen) and what it issues. `renames`: identities the transition
 *  rewrote; the engine follows them in the stored acks (only the core
 *  writes the effect cache; the sealed envelopes stay untouched). */
export interface Applied {
  state: HolderState
  outbound?: OutboundDraft[]
  events?: EventDraft[]
  duties?: Duty[]
  renames?: IdentityRename[]
  /** documents of this holder the transition ends: the engine fails each in this commit
   *  (`failed(task-expired)`), keeps its envelope and its history, takes its retry away and says so
   *  (`delivery.status`); no failure handler runs. Each is in the outbox and not terminal. Which
   *  transition may end what is a rule of the commit (invariants.ts, the outbox). */
  close?: string[]
  /** passed through to the caller: what became of each thing handed in */
  detail?: unknown
}

/** A refused act: nothing commits — except an Encounter aging latch
 *  (`latch`, receive.ts TaskRefusal): then exactly that state and the
 *  raised lastWhen commit, without a journal entry, outbound or event. */
export interface Refusal { ok: false, code: ActError, ref?: string, latch?: HolderState }

/** The Encounter latch exception (receive.ts TaskRefusal): a latch state
 *  differs from its base in encounter.challenges alone; every challenge it
 *  keeps is byte-identical, and every one it removes is aged at `when`, the
 *  commit's authoritative time (Encounter 5190, 5260). Anything else is a
 *  programming error and throws. */
function checkLatch (base: Readonly<HolderState>, latch: Readonly<HolderState>, when: Millis): void {
  for (const k of Object.keys(base) as Array<keyof HolderState>) {
    if (k === 'encounter') continue
    if (base[k] !== latch[k]) throw new Error(`engine: an aging latch changed ${k}`)
  }
  const e = base.encounter, l = latch.encounter
  for (const k of Object.keys(e) as Array<keyof HolderState['encounter']>) {
    if (k !== 'challenges' && e[k] !== l[k]) throw new Error(`engine: an aging latch changed encounter.${k}`)
  }
  for (const [v, c] of Object.entries(l.challenges)) {
    if (!Object.hasOwn(e.challenges, v)) throw new Error('engine: an aging latch added a challenge')
    if (jcs(c) !== jcs(e.challenges[v])) throw new Error(`engine: an aging latch changed the challenge ${v}`)
  }
  for (const [v, c] of Object.entries(e.challenges)) {
    if (!Object.hasOwn(l.challenges, v) && !challengeAged(c.tCh, when)) throw new Error(`engine: an aging latch removed the unaged challenge ${v}`)
  }
}

/** One command of a module. `human` acts need an actId and are journaled. */
export interface CommandDef<I = any, P = any> {
  human: boolean
  prepare?: (ctx: PrepareCtx, input: I) => Promise<P>
  /** synchronous and pure: must not mutate `state`, returns a new object */
  apply: (state: Readonly<HolderState>, prepared: Prepared<P>, input: I, when: Millis) => Applied | Refusal
}

/**
 * A received task type's handler, keyed by its full task URI with
 * version (note §4.3; receive.ts runs it). `decode` is the payload's
 * decoder and validator (stage 7: refuse 'malformed'; stage 8: any other
 * reason); `prepare` the async stage-8 work (MAC checks, key agreement),
 * which may also refuse; `apply` the synchronous stage-9 transition. The
 * core, never the handler, writes the effect-cache entry with its ack in
 * the same commit and releases the events after it; a handler whose
 * state touches `effects` is a programming error and throws.
 */
export interface TaskHandler<T = any, P = any> {
  /** the registry entry's proof declaration (Delivery 4.4): whether the
   *  document itself carries a `proof` (its artifacts' own MACs and
   *  signatures are the payload's business); checked at stage 6 */
  proof: 'absent' | 'required'
  decode: (payload: unknown) => T | TaskRefusal
  /** the acceptance binding of a document that may arrive on an own key no
   *  tuple carries yet (receive.ts): the counterpart's key agreement and
   *  contact, from the document itself, or a refusal; absent: the arrival
   *  tuple's binding (Delivery 4.4) */
  channel?: (state: Readonly<HolderState>, doc: ReceivedDocument<T>, rkid: string) => Channel | TaskRefusal
  /** under the arrival tuple's binding: the document may arrive on a tuple
   *  a chaining deactivated, because the handler binds it to the tuples an
   *  act pinned and checks that pin itself (Trust 8270); absent: the arrival
   *  tuple must be the active head of a live relationship (6190, 6240) */
  pinned?: true
  /** under the arrival tuple's binding: the document may arrive on any tuple of a live relationship, also one
   *  that does not lead it. The key of the tuple is live, the tuple is the relationship's and the issuer its
   *  counterpart, as for any document; only the head is not asked. For what must not be lost while two sides
   *  lead different tuples of one relationship (a message). The handler books against the relationship, not
   *  the tuple, where one document must not take effect twice */
  anyTuple?: true
  /** whether this holder takes the type at all, on the state the preparation reads: where it answers false the
   *  document is failed(unknown-type) at stage 6, before proof and decode, as if no handler were registered.
   *  Absent: always. For a type one version of the holder's rules takes and another does not (the continuity
   *  mapping 0.1 and a holder that keeps the recognition register, trust-protocol#271) */
  applies?: (state: Readonly<HolderState>) => boolean
  prepare?: (ctx: PrepareCtx, doc: ReceivedDocument<T>, arrival: Arrival) => Promise<P | TaskRefusal>
  /** the proof of the document alone, with what it covers of the document's freshness, or null: asked for a
   *  document that is refused because its arrival tuple no longer leads (6240). It reads, checks the proof under
   *  the keys of the arrival tuple and writes nothing; the document stays refused whatever it answers */
  evidence?: (ctx: PrepareCtx, doc: ReceivedDocument<T>, arrival: Arrival) => Promise<LifeEvidence | null>
  /** a TaskDiscarded commits its `state` as the disposition `discarded`
   *  (no effect-cache entry, no ack): a resource-limit discard (Trust 5365) */
  apply: (state: Readonly<HolderState>, prepared: Prepared<P>, doc: ReceivedDocument<T>, arrival: Arrival) => Applied | TaskRefusal | TaskDiscarded
}

/** What a duty's apply sees beside the state: its preparation. */
export interface DutyCtx<P = unknown> {
  readonly prepared: Prepared<P>
  /** the holder's retry backoff (RetryPolicy): the delay before attempt
   *  n, for duties that re-schedule themselves (dueAt) */
  readonly backoff: (attempt: number) => number
}

/**
 * A duty kind's handler at one version (note §2.1 duties), run by
 * resume(when). A duty of the kind at another `v` stays untouched and is
 * announced as duty.unsupported. `awaitHolds` is the module's pure
 * condition for a duty that carries an `awaitHead` (6596); without it
 * such a duty never runs. `apply` returning Applied fulfils the duty
 * (the engine removes it in the same commit); 'not-due' and a refusal
 * leave it as it is.
 */
export interface DutyHandler<P = any> {
  v: number
  /** `room`: for a handler whose one duty carries many documents, how much more this resume takes */
  prepare?: (ctx: PrepareCtx, duty: Duty, room?: Room) => Promise<P>
  awaitHolds?: (state: Readonly<HolderState>, duty: Duty) => boolean
  apply: (state: Readonly<HolderState>, duty: Duty, ctx: DutyCtx<P>, when: Millis) => Applied | Refusal | 'not-due'
}

/**
 * A module's reconciliation sweep (Trust 5.4), run by resume(when) after
 * the duties, on the state they left. `prepare` sees resume's
 * snapshot (the state before the duties); `apply` re-checks every prepared piece
 * against the state it gets and skips one whose inputs moved, reporting
 * `deferred` (resume then names `when` as nextDueAt). `pending` is the
 * pure answer to "would the sweep issue now?", as keys: an operation
 * other than resume whose commit adds a key names `when` as its
 * nextDueAt, the app's cue to call resume (engine.ts header). `room` is
 * what this resume still takes: a sweep asks it before each piece whether
 * to begin it, and, once it is formed, whether it is taken (resume-room.ts).
 */
export interface SweepHandler<P = any> {
  pending: (state: Readonly<HolderState>, when: Millis) => string[]
  /** the top-level state parts `pending` reads; where given, an operation
   *  that replaced none of them skips `pending` (its keys cannot change) */
  reads?: ReadonlyArray<keyof HolderState>
  prepare: (ctx: PrepareCtx, room?: Room) => Promise<P>
  apply: (state: Readonly<HolderState>, prepared: Prepared<P>, when: Millis, room?: Room) => Applied & { deferred?: boolean }
}

/**
 * What a verified delivery-ack does for the module whose task type the
 * acknowledged outbox item carries (receive.ts, the common ack path):
 * synchronous and pure, inside the ack's transaction, after the item is
 * marked delivered. Adapter reports never reach it: only a verified ack
 * completes (ports.ts DeliveryReport, 5660).
 */
export type AckHandler = (state: Readonly<HolderState>, ref: string, when: Millis) => Applied

/**
 * What the module whose task type an outbox item carries does when that
 * item turns failed (a failed report, or the holder's give-up at the
 * horizon): synchronous and pure, inside that transaction, after the item
 * is marked failed. Its duties are folded into the state (an id already
 * open is kept as it is); it must not write the effect cache.
 */
export type FailureHandler = (state: Readonly<HolderState>, ref: string, when: Millis, ctx: { readonly backoff: (attempt: number) => number }) => Applied

/**
 * What a human's choice on a prompt of one kind does in its domain
 * (prompts.ts): synchronous and pure like apply, run inside the decision's
 * own transition, so the domain effect and the closing commit together.
 * It sees the prompt still open; the prompts module removes it after. A
 * refusal refuses the decision.
 */
export type DecisionHandler = DecisionFn | DecisionDef

/** The synchronous form: the domain effect needs no preparation. */
export type DecisionFn = (state: Readonly<HolderState>, prompt: Readonly<Prompt>, choice: PromptChoice, when: Millis) => Applied | Refusal

/**
 * The prepared form, for a domain effect that signs or seals (the
 * counter-step, the membership accept, the introduction's consent):
 * `prepare` runs in the decision's preparation against its snapshot, the
 * prompt still open there; `apply` gets its value bound to that snapshot.
 */
export interface DecisionDef<P = any> {
  prepare?: (ctx: PrepareCtx, prompt: Readonly<Prompt>, choice: PromptChoice) => Promise<P>
  apply: (state: Readonly<HolderState>, prompt: Readonly<Prompt>, choice: PromptChoice, when: Millis, prepared: Prepared<P>) => Applied | Refusal
}

/** A domain module: what it registers with the engine. */
export interface HolderModule {
  name: string
  commands: Record<string, CommandDef>
  tasks?: Record<string, TaskHandler>
  duties?: Record<string, DutyHandler>
  /** reconciliation sweeps, run by resume after the duties, by name */
  sweeps?: Record<string, SweepHandler>
  /** what the module settles before a resume, by name: the engine runs each, in the order registered, as a
   *  commit of its own (an act under that name, not human, with no input) before the outbox, the duties and the
   *  sweeps of every resume, and before anything is handed over. A step answers: a port that fails is its own to
   *  catch and to come back for (`nextDueAt`); one that throws fails the resume, as any preparation does. What it
   *  ends, announces or names as due is part of the resume's result. A step that returns the state it was given
   *  and nothing else commits nothing. Where the store refuses the commit as larger than one carries, nothing of it
   *  stands: a step with `tooLargeAgain` is then left undone, the resume goes on and is due again so many
   *  milliseconds later at the latest (every resume tries); without it the resume throws */
  opening?: Record<string, CommandDef<undefined> & { readonly tooLargeAgain?: Millis }>
  /** a document of the outbox the module withholds on this state: the transport view does not offer it and no
   *  permission to hand it over holds, also one given before. For a document a rule has ended in every state
   *  that follows (whatever engine reads the state, and whether or not it has settled it yet) */
  withholds?: (state: Readonly<HolderState>, item: Readonly<OutboxItem>) => boolean
  /** ack handlers by the full task type URI of the acknowledged document;
   *  at most one per type across all modules */
  acks?: Record<string, AckHandler>
  /** failure handlers by the full task type URI of the failed document;
   *  at most one per type across all modules */
  failures?: Record<string, FailureHandler>
  /** task types whose documents the module re-issues itself (a fresh
   *  document, never a reproduction): the outbox never re-emits their
   *  items and gives them up only at the horizon. Trusted as registered:
   *  the engine checks no ownership of the types named, since modules are
   *  part of the library, not app plug-ins */
  ownRetries?: readonly string[]
  /** own rkids the module still needs although no live tuple carries
   *  them: tick does not tombstone them. Trusted as registered, like
   *  ownRetries: no check that the module has any claim to the keys */
  keepKeys?: (state: Readonly<HolderState>, when: Millis) => Iterable<string>
  /** the module's own retention, run by tick after the engine's: pure and
   *  synchronous, returning the same state object where nothing goes, and
   *  finding nothing more to do on the state it returned with room for all.
   *  It is run without a commit as well, as are `released`, `keepKeys` and
   *  `discard`: every act, receipt, report and resume asks whether a tick
   *  has something to do, on states that may never be written. So it is
   *  cheap, notes nothing outside the state, and does not throw: one that
   *  does fails the tick, not the operation that asked. One operation can
   *  run each of these hooks several times, and no number is promised: it
   *  can ask that question of more than one state, a `retain` or `discard`
   *  that does not fit is run again with less room, and a round that is
   *  refused is formed again.
   *  `room`: what this tick still takes, asked before each piece that
   *  leaves (tick-room.ts), and told (`count`) of what follows from one.
   *  What a hook changes without a word is one piece, not divided: over a
   *  persistence that bounds a commit it goes before what the hook asks for
   *  where both do not fit, waits, whole, for a tick that has room for it,
   *  and is set aside where no commit carries it */
  retain?: (state: Readonly<HolderState>, when: Millis, room?: Room) => HolderState
  /** what the module holds that nothing needs any more and that may wait: tick's last step, after everything
   *  else the tick lets go. Pure and synchronous like `retain`, and asking the same room in the same way; it only
   *  removes, and writes neither the addresses nor the effect cache */
  discard?: (state: Readonly<HolderState>, when: Millis, room?: Room) => HolderState
  /** run by tick after the address retention, in the same commit, where
   *  the tick made address keys tombstones: with the rkids it just made
   *  tombstones (a member key that left without one is not among them),
   *  on the state the retention left. What a module holds about a tuple
   *  whose key is gone, it lets go here. Pure and synchronous; it writes
   *  neither the addresses nor the effect cache */
  released?: (state: Readonly<HolderState>, rkids: readonly string[], when: Millis) => HolderState
  /** the times at which the module's `retain` (run by tick) changes the
   *  state: counted into nextDueAt (the timer contract, the header) */
  deadlines?: (state: Readonly<HolderState>) => Iterable<Millis>
  /** at most one handler per prompt kind across all modules; collected by
   *  createHolder for the prompts module (prompts.ts) */
  decisions?: Partial<Record<PromptKind, DecisionHandler>>
  /** run in the stage-9 transaction of every document disposed `unique`
   *  (through a task handler, after it; or a verified delivery-ack, after
   *  its ack handler), on the state it left: pure and
   *  synchronous, returning the same object where nothing changes; it must
   *  not write the effect cache (the readiness of a tuple, Message Tasks
   *  5.1). `took`: whether the document's own handler changed the state: a
   *  handler may take the same document again after its cache entry went
   *  and change nothing (a profile of the revision held), and then it is
   *  `unique` and nothing new */
  accepted?: (state: Readonly<HolderState>, doc: ReceivedDocument, arrival: Arrival, took: boolean) => HolderState
  /** run in the transaction of a document that is refused at its arrival tuple (6240) and that its handler
   *  proved the counterpart's (`TaskHandler.evidence`): a sign of life on a tuple that no longer leads. Pure and
   *  synchronous, returning the same object where nothing changes; the refusal stands, no acknowledgement and no
   *  cache entry follow, and it writes neither the effect cache nor the outbox */
  alive?: (state: Readonly<HolderState>, alive: Alive, when: Millis) => HolderState
  /** whether the module's `alive` does anything on this state: where no module's does, a document refused
   *  at its arrival tuple is not proven at all (no key is used for it). Absent: always */
  heedsAlive?: (state: Readonly<HolderState>) => boolean
  /** the acknowledgements of documents this holder holds no outbox item
   *  of; at most one module */
  elsewhere?: ElsewhereAcks
  /** run on every commit that changes the stock of the own devices, the
   *  contacts, the relationships or the outbox as the transition left it
   *  (a delivery, a retention; not a document the commit issues), with the state
   *  before and the state the transition left: the events of what the
   *  module derives from them. In a batch of reports it is run on each
   *  report that changes something. Pure and synchronous; it stores nothing */
  changed?: (before: Readonly<HolderState>, after: Readonly<HolderState>) => EventDraft[]
}

/** A module that keeps the counterpart's acknowledgements of documents
 *  another device of the same person sent (own/holder.ts). `admits`: on the
 *  preparation's snapshot, whether an acknowledgement of `ref`, of which the
 *  outbox holds no item, is judged at all. `keep`: in the transaction, the
 *  state with the verified acknowledgement kept; `full` where it cannot be
 *  kept, and then nothing completes. Such an acknowledgement completes
 *  again when it comes again after its cache entry was retained: the
 *  accepted hooks run again, so they are idempotent. Pure and synchronous; it must not
 *  write the effect cache or the outbox. */
export interface ElsewhereAcks {
  admits (state: Readonly<HolderState>, ref: string): boolean
  keep (state: Readonly<HolderState>, fact: { ref: string, threadId: string, rkid: string, issuer: string, keyAgreement: string }, when: Millis): { state: HolderState } | 'full'
}

/** The ports of a holder (note §3); retry fields fall back to ENGINE_DEFAULTS. */
// ── the gated act: a commit, then one send ─────────────────────────────

/** What a gated act sends once its commit has landed: one POST. `holds`
 *  says whether it may still go at a time (the window of the request it
 *  answers); it is pure and reads nothing but its argument. */
export interface GatedPost {
  url: string
  body: string
  maxBytes: number
  holds: (nowMs: Millis) => boolean
}

/** A gated act's transition: an act's, and what to send after its commit. `holds` is a condition of time for
 *  the act itself, for one that sends nothing: it must hold at the time of the decision, at the holder's time
 *  and at the clock as read, like a post's (which an act that sends names at its post). Pure. */
export interface GatedApplied extends Applied { post?: GatedPost, holds?: (nowMs: Millis) => boolean }

/**
 * One gated act. `input` is bound and hashed into the journal like any
 * human act's; `carry` is handed through untouched and never stored (what
 * the typed entry resolved before the call: a checked request, a handle).
 * `apply` decides at the time the engine read after the preparation; a
 * refusal commits nothing. A latch is not taken here: the type has none,
 * and one that arrives all the same (JavaScript) throws.
 */
export interface GatedDef<I = any, C = any, P = any> {
  prepare?: (ctx: PrepareCtx, input: I, carry: C) => Promise<P>
  apply: (state: Readonly<HolderState>, prepared: Prepared<P>, input: I, carry: C, when: Millis) => GatedApplied | GatedRefusal
}

/** A gated act's refusal: an act's, without the latch (which commits a state, and a gated refusal commits nothing). */
export type GatedRefusal = Omit<Refusal, 'latch'> & { latch?: never }

// held at compile time: a refusal with a latch is no result of a gated def, one without is
type LatchIsRefused = { ok: false, code: 'unknown-contact', latch: HolderState } extends ReturnType<GatedDef['apply']> ? never : true
type PlainRefusalIsTaken = { ok: false, code: 'unknown-contact', ref: string } extends ReturnType<GatedDef['apply']> ? true : never
const gatedRefusalHolds: [LatchIsRefused, PlainRefusalIsTaken] = [true, true]
void gatedRefusalHolds

/** The gate of an engine: its acts, the way to send, and the clock. */
export interface Gate {
  defs: Readonly<Record<string, GatedDef>>
  transport: Pick<Transport, 'post'>
  now: () => Millis
}

/** Whether a gated act sent, apart from what it committed. */
export type GatedSent =
  /** the transport's `post` was called in the branch of the commit, once; `reply` is what it
   *  answered. Whether anything left the device is the transport's to say: an error value of
   *  its own checks (a URL it refuses) means nothing did */
  | { state: 'started', reply: Fetched | { error: string } }
  /** committed, and nothing went out: the act had nothing to send, the engine was closed
   *  meanwhile, the window had run out by the commit's end, or the clock gave no time */
  | { state: 'not-sent', why: 'nothing-to-send' | 'closed' | 'window' | 'clock' }
  /** it cannot be said: the journal answered for an act committed before (it does not
   *  record a send), or the transport's `post` threw instead of answering */
  | { state: 'unknown' }

export type GatedResult =
  | { ok: true, replayed: boolean, outbound: Outbound[], events: HolderEvent[], nextDueAt?: Millis, sent: GatedSent }
  | { ok: false, code: ActError, ref?: string }

export interface EnginePorts {
  store: Store
  keys: KeyProvider
  entropy?: Entropy
  log?: Log
  access?: Access
  retry?: Partial<RetryPolicy>
  crypto?: CryptoHandle
}

/** Engine options beside the ports. `check` runs on every commit before
 *  the store's CAS, on the state read and the state about to be written,
 *  with the operation; a throw aborts the operation and nothing commits
 *  (createHolder's `invariants: true`, invariants.ts). A batch of reports
 *  runs it on every step (`report` with its status), as if each were a
 *  commit, and where more than one changed something on the commit itself
 *  (`report` without a status). */
export interface EngineOptions {
  check?: (before: Readonly<HolderState>, after: Readonly<HolderState>, op: CommitOp) => void
  /** where no Access port is given: an Access over each preparation's own
   *  snapshot (createHolder passes the membership module's localAccess) */
  accessFrom?: (state: Readonly<HolderState>) => Access
  /** the gated acts with their way to send and their clock (`Engine.gated`); none without it */
  gate?: Gate
  /** how much one resume changes before it commits (resume-room.ts); another than what its persistence's
   *  capacity gives is for tests */
  resumeBudget?: ResumeBudget
  /** the same of one tick (tick-room.ts) */
  tickBudget?: ResumeBudget
}

/** Announced after every commit of this engine, with its commitSeq. */
export type CommitListener = (commit: { commitSeq: Dec, events: HolderEvent[] }) => void

/** A deep-frozen decoded state and its commitSeq. */
export interface EngineSnapshot { state: Readonly<HolderState>, commitSeq: Dec }

export interface Engine {
  /** the names registered at construction, frozen */
  readonly registry: Readonly<{ commands: readonly string[], tasks: readonly string[], duties: readonly string[], sweeps: readonly string[] }>
  act (command: string, input: unknown, when: Millis, opts?: { actId?: string }): Promise<ActResult>
  /**
   * A gated act: a human act whose one POST is started by the engine itself,
   * in the branch of its successful commit and nowhere else. It takes no
   * time from the caller: the gate's clock is read when the act is called,
   * again after every preparation (that time decides in `apply`), and again
   * right before the POST. Nothing is awaited between that last reading,
   * the check that the engine is open and the window holds, and the call
   * of the transport. A refusal, a conflict past the retry bound and a
   * commit of unknown outcome send nothing; a repeat under the same key
   * answers from the journal and sends nothing. Only the answer to the
   * POST is awaited outside the queue.
   *
   * `key` names the act in the journal. The engine forms the actId from
   * it under a prefix of its own (`GATED_PREFIX`), under which `act`
   * takes no id, and marks the journal entry as a gated act's: an entry an
   * app's act left under that id (a journal written before the prefix was
   * kept) is told apart and answered `actid-foreign`, never taken for the
   * act's own.
   */
  gated (name: string, input: unknown, carry: unknown, key: string): Promise<GatedResult>
  /** expiry and retention: effects, prompts, the act journal, terminal
   *  outbox items, address keys to tombstones; raises lastWhen */
  tick (when: Millis): Promise<ActResult>
  /** re-emits due outbox items (attempt + 1) or gives them up, runs due
   *  duties, re-emits unsent acks: no more than one commit of the store
   *  carries, and due again at once (nextDueAt = `when`) while work is left */
  resume (when: Millis): Promise<ResumeResult>
  /** an adapter's delivery report (Delivery §6.1); on an ack's digest it
   *  marks the stored ack sent */
  report (report: DeliveryReport, when: Millis): Promise<ActResult>
  /** several reports, applied in order and committed together (Holder.reportBatch) */
  reportBatch (reports: readonly DeliveryReport[], when: Millis): Promise<ReportBatchResult>
  /** an arriving envelope: Delivery §6.2 stages 1–9 (receive.ts) */
  /** `opts.via`: the line the envelope arrived on, as the app names it (the origin of the binding and its carrier
   *  nonce: two texts of 1 to 512 characters, else a TypeError). The holder keeps it with what it owes for the
   *  document, in the commit of the reception: the acknowledgement, its retries and the transport entry of it
   *  name it, and the answer to a duplicate names the line the duplicate arrived on. It is never on the wire and
   *  the library reads nothing from it */
  receive (env: unknown, when: Millis, opts?: { via?: Via }): Promise<ReceiveResult>
  subscribe (listener: CommitListener): () => void
  snapshot (): Promise<EngineSnapshot>
  /** the journaled result of the human act `actId`, or `unknown-act`: a
   *  pure read in the queue — never runs, gives up or commits anything */
  replay (actId: string, when: Millis): Promise<ReplayResult>
  /** what the holder keeps for transport at `when` (Delivery RLTP-DEL-6120):
   *  refused until a resume of this engine has completed */
  pendingTransport (when: Millis): Promise<TransportView | TransportRefusal>
  /** whether `entry`, issued by this engine, may be handed over now: open,
   *  still pending in the store, its envelope unchanged, before notAfter */
  mayHandOver (entry: TransportEntry, when: Millis): Promise<boolean>
  /** the hand-over itself: checks as mayHandOver, then calls `start` inside
   *  the engine's queue, so no operation of this engine runs between the
   *  check and the start of the deposit; `start` returns whether it started
   *  one (a resend entry's grant is used up then). Resolves to the check's
   *  verdict and `start`'s answer together; false when closed */
  handOver (entry: TransportEntry, when: Millis, start: () => boolean): Promise<boolean>
  /** ends this engine: later operations reject with InfraError('closed');
   *  resolves once the operation running at the call has finished, after
   *  which this engine commits nothing more */
  close (): Promise<void>
  readonly closed: boolean
  /** the crypto handle this engine resolved and probed when it was built: whoever hashes or verifies beside
   *  it uses this one, not a second reading of the ports */
  readonly crypto: CryptoHandle
}

// ── defaults ───────────────────────────────────────────────────────────

const DAY = 86_400_000

/** Defaults of the retry policy and the retention it implies. */
export const ENGINE_DEFAULTS = Object.freeze({
  /** 30 s, doubling, at most 6 h */
  backoff: (attempt: number): number => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 6 * 3_600_000),
  /** P7D, inside Delivery's give-up range [P1D, P90D]; the only give-up */
  horizonMs: 7 * DAY,
  commitAttempts: 8,
  /** max(P90D, horizonMs) with the default horizon */
  retentionMs: 90 * DAY,
})

/** Delivery's give-up range for horizonMs: [P1D, P90D]. */
const HORIZON_MIN = DAY
const HORIZON_MAX = 90 * DAY

/** The prefix of the actIds of gated acts, and of the input hash in their journal entries. `act` takes no id
 *  under it, so an id of a gated act is the engine's. */
export const GATED_PREFIX = 'gated:'

const BUILTIN = ['tick', 'resume', 'report', 'receive'] as const

/** As many reports as one `reportBatch` takes: a batch is one turn of the engine's queue, and its reports are applied
 *  without a pause between them. */
export const REPORT_BATCH_MAX = 256
/** Up to this number a `reportBatch` tries every number of reports where the store refuses them as too large; above it
 *  only all, a half, a quarter and so on. Each try forms a commit within the one turn of the engine's queue, so this
 *  bounds the turn. */
export const REPORT_SEARCH_MAX = 32

/** One document the holder keeps for transport (Delivery RLTP-DEL-6120):
 *  issued by one engine's pendingTransport, deep-frozen; only that engine's
 *  mayHandOver accepts it, and only while it stays pending. */
export interface TransportEntry {
  readonly digest: string
  /** an outbox document, or a stored acknowledgement */
  readonly kind: 'document' | 'ack'
  readonly envelope: Envelope
  readonly type: string
  readonly threadId: string
  readonly recipient: Recipient
  /** emissions on the holder's retry schedule so far */
  readonly attempt: number
  /** the first submission as the holder recorded it (an ack: its effect's
   *  commit): an adapter's own horizon counts from here, never from when
   *  it took the entry over (Delivery RLTP-DEL-6130) */
  readonly since: Millis
  /** the send deadline: from then on it is given up (or, an ack, no longer
   *  offered) and never handed over again */
  readonly notAfter: Millis
  /** when the holder's retry schedule next re-offers it (absent: due, or held) */
  readonly nextAttemptAt?: Millis
  /** the adapter's last report on it was awaiting-transport */
  readonly held?: PreTransportReason
  /** a duplicate's answer due (Delivery RLTP-DEL-6330, 6335), beside the
   *  ack's retries: its number (StoredAck.answers), its deadline the
   *  effect's retention; its begun hand-over ends it */
  readonly resend?: number
  /** an acknowledgement's entry: the line to hand it over on, where the app named one at reception: for the
   *  acknowledgement's retries the line the document arrived on, for a duplicate's answer the line the duplicate
   *  arrived on (`receive`'s `via`) */
  readonly via?: Via
}

/** One accepted document the holder offers for binding a counterpart's
 *  answers only (Delivery RLTP-DEL-6150): its sealed envelope and first
 *  submission, from which a carrier adapter recomputes what the document
 *  travelled under. It authorizes no hand-over (mayHandOver refuses it),
 *  and neither its presence nor its absence is leave or stop (6135).
 *  Derived from the outbox, deep-frozen. */
export interface AnswerableEntry {
  readonly digest: string
  readonly kind: 'document'
  readonly envelope: Envelope
  readonly recipient: Recipient
  /** the first submission as the holder recorded it, as on TransportEntry */
  readonly since: Millis
  /** accepted with the feature held (RLTP-DEL-6140) */
  readonly held: boolean
}

/** pendingTransport's answer: the set at `at` — the `when` asked for, or
 *  the holder's lastWhen if that is later — and the commit it was read at.
 *  `entries` is the custody set (6120); `answerable` the accepted
 *  documents not yet terminal, for binding answers only (6150). */
export interface TransportView {
  readonly ok: true
  readonly commitSeq: Dec
  readonly at: Millis
  readonly entries: readonly TransportEntry[]
  readonly answerable: readonly AnswerableEntry[]
}

/** pendingTransport refuses until a resume of this engine has completed:
 *  the transitions due at the opening come first (RLTP-DEL-6130, 6135). */
export interface TransportRefusal { readonly ok: false, readonly code: 'not-resumed' }
const TASK_URI = /^[a-z][a-z0-9+.-]*:\S+\/[0-9]+\.[0-9]+$/

// ── helpers ────────────────────────────────────────────────────────────

const ALGORITHMS = ['Ed25519', 'X25519', 'HKDF', 'HMAC', 'AES-GCM', 'SHA-256'] as const

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o }

/** Resolves the WebCrypto handle and probes every algorithm the library uses. */
async function resolveCrypto (c?: CryptoHandle): Promise<CryptoHandle> {
  const h = c ?? (globalThis.crypto as CryptoHandle | undefined)
  const S = h?.subtle
  if (!S || typeof S.importKey !== 'function' || typeof S.digest !== 'function') throw new CryptoUnavailableError(['subtle', ...ALGORITHMS])
  const k = new Uint8Array(32).fill(1)
  const probes: Record<typeof ALGORITHMS[number], () => Promise<unknown>> = {
    Ed25519: () => S.importKey('pkcs8', concat(ED_PKCS8, k), { name: 'Ed25519' }, false, ['sign']),
    X25519: () => S.importKey('pkcs8', concat(X_PKCS8, k), { name: 'X25519' }, false, ['deriveBits']),
    HKDF: () => S.importKey('raw', k, 'HKDF', false, ['deriveBits']),
    HMAC: () => S.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    'AES-GCM': () => S.importKey('raw', k, { name: 'AES-GCM' }, false, ['encrypt']),
    'SHA-256': () => S.digest('SHA-256', k),
  }
  const ok = await Promise.all(ALGORITHMS.map(async (a) => { try { await probes[a](); return true } catch { return false } }))
  const missing = ALGORITHMS.filter((_, i) => !ok[i])
  if (missing.length) throw new CryptoUnavailableError(missing)
  return h as CryptoHandle
}

const te = new TextEncoder()
/** The stack's document digest (u + multihash sha2-256 over JCS), on the resolved handle. */
const digestOf = async (S: SubtleCrypto, x: unknown): Promise<string> =>
  'u' + b64uOf(concat(Uint8Array.from([0x12, 0x20]), new Uint8Array(await S.digest('SHA-256', te.encode(jcs(x))))))

/** Drops undefined object members (as JSON does) without hiding what jcs refuses. */
const dropUndefined = (x: unknown): unknown => {
  if (x === null || typeof x !== 'object') return x
  if (Object.getOwnPropertySymbols(x).length > 0) return x
  if (Array.isArray(x)) {
    if (Object.getOwnPropertyNames(x).length !== x.length + 1) return x
    for (let i = 0; i < x.length; i++) if (!(i in x)) return x
    return x.map(dropUndefined)
  }
  const proto = Object.getPrototypeOf(x)
  if (proto !== null && proto !== Object.prototype) return x
  if (Object.getOwnPropertyNames(x).length !== Object.keys(x).length) return x
  // own data properties, never assignment: a "__proto__" key stays a key
  // (assignment would hit the inherited setter and change the prototype)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(x)) {
    if (v !== undefined) Object.defineProperty(out, k, { value: dropUndefined(v), enumerable: true, writable: true, configurable: true })
  }
  return out
}

/** The act input as bound at the call: canonical JSON, deep-frozen. A
 *  "__proto__" member is an ordinary key throughout: jcs serializes own
 *  keys (Object.keys) and JSON.parse defines own data properties, so it is
 *  hashed, journaled and handed to prepare/apply like any other key. */
const bindInput = <T>(x: T): T => freezeDeep(JSON.parse(jcs(x === undefined ? null : dropUndefined(x))) as T)
/** A report as the caller hands it in, bound, and of the form of one, before anything is applied and whatever document
 *  it names. What is none throws. */
function reportInput (x: unknown): DeliveryReport {
  const bound = bindInput(x), fault = reportFault(bound)
  if (fault !== null) throw new TypeError(`not a delivery report: ${fault}`)
  return bound as DeliveryReport
}

/**
 * Which of the first `taken` reports say where a document waits and are overtaken: the next report about the same
 * document says again that it waits, whatever the reasons. (Every other report ends the waiting: an accepted
 * document is never submitted again.) A report about the answer to a duplicate says nothing of the acknowledgement's
 * own waiting; `resend` on a document of the outbox means nothing, as in #reportDef.
 */
function overtaken (state: Readonly<HolderState>, reports: readonly DeliveryReport[], taken: number): ReadonlySet<number> {
  const past = new Set<number>()
  /** the documents of which the next report says that they wait */
  const waits = new Set<string>()
  for (let i = taken - 1; i >= 0; i--) {
    const { digest, status, resend } = reports[i]
    if (resend !== undefined && !Object.hasOwn(state.outbox, digest)) continue
    if (status !== 'awaiting-transport') waits.delete(digest)
    else if (waits.has(digest)) past.add(i)
    else waits.add(digest)
  }
  return past
}

/** What one report of a batch came to. `met`, `left`: the states around it, where it changed something. */
type ReportStep = Refusal | { events: HolderEvent[], due?: Millis, met?: Readonly<HolderState>, left?: Readonly<HolderState> }
/** The first reports of a batch applied to one stock: `candidate`, the commit, where applying the last of them
 *  formed it. */
interface WalkedReports { steps: ReportStep[], left: Readonly<HolderState>, events: HolderEvent[], changes: number, candidate?: Candidate | undefined }
/** What the first k reports come to, and the state alone they leave (#reportWalk). */
interface ReportWalk { first: (k: number) => WalkedReports, leaves: (k: number) => Readonly<HolderState> | null }
/** `state` with the document, or the acknowledgement, waiting as it does in `as`: nothing else of an acknowledgement
 *  is another one, since a duplicate's answer may have ended between the two. */
function waitingAs (state: Readonly<HolderState>, as: Readonly<HolderState>, digest: string): Readonly<HolderState> {
  if (Object.hasOwn(state.outbox, digest)) return { ...state, outbox: { ...state.outbox, [digest]: as.outbox[digest] } }
  const eff = ackEffects(state).get(digest)
  if (eff === undefined) return state
  const { held: _h, nextAttemptAt: _n, ...ack } = state.effects[eff].ack!, { held, nextAttemptAt } = as.effects[eff].ack!
  return { ...state, effects: { ...state.effects, [eff]: { ...state.effects[eff], ack: { ...ack, ...(held !== undefined ? { held } : {}), ...(nextAttemptAt !== undefined ? { nextAttemptAt } : {}) } } } }
}

/** What `receive` hands its definition: the envelope as bound, and the line the app named for it. */
interface ReceiveInput { readonly env: unknown, readonly via: Via | undefined }
/** As many duplicates' answers as a holder keeps due for one document at once, each for a line of its own. */
export { ANSWERS_DUE_MAX }
const sameLine = (x: Readonly<Via> | undefined, y: Readonly<Via> | undefined): boolean =>
  x === undefined ? y === undefined : y !== undefined && x.domain === y.domain && x.nonce === y.nonce
/** The line an app names at reception, read once into a value of the engine's own: two texts of 1 to 512
 *  characters. Absent options, or none named: undefined. Anything else is the caller's fault and throws. */
function viaOf (opts: unknown): Via | undefined {
  if (opts === undefined) return undefined
  if (opts === null || typeof opts !== 'object') throw new TypeError('receive: opts is an object')
  const v = (opts as { via?: unknown }).via
  if (v === undefined) return undefined
  if (v === null || typeof v !== 'object') throw new TypeError('receive: via is { domain, nonce }')
  const { domain, nonce } = v as { domain?: unknown, nonce?: unknown }
  // a text the codec can keep: a lone surrogate is none (it would be taken here and fail at the write)
  const text = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && [...x].length <= 512 && !/\p{Surrogate}/u.test(x)
  if (!text(domain) || !text(nonce)) throw new TypeError('receive: via names its domain and its nonce, each a text of 1 to 512 characters')
  return Object.freeze({ domain, nonce })
}

/** when + ceil(delay), clamped to safe integer milliseconds. */
/** Among the times #run works with: there is work to do now. It is earlier than every deadline and equal to none,
 *  so no deadline is taken for it; the result of a call names the call's time in its place. */
const AT_ONCE = -Infinity
const dueAt = (when: Millis, delay: number): Millis => {
  const d = Number.isNaN(delay) ? 0 : Math.max(0, Math.ceil(delay))
  return Math.min(when + d, Number.MAX_SAFE_INTEGER)
}

/** A port whose rejections become InfraError(code); InfraError passes as is. */
function guard<T extends object> (port: T, names: ReadonlyArray<keyof T & string>, code: InfraErrorCode, wrapResult?: (r: any) => unknown): T {
  const out: Record<string, unknown> = {}
  for (const n of names) {
    out[n] = async (...args: unknown[]) => {
      let r: unknown
      try { r = await (port[n] as (...a: unknown[]) => Promise<unknown>).apply(port, args) } catch (e) {
        throw e instanceof InfraError ? e : new InfraError(code, `${code}: ${n} failed`, { cause: e })
      }
      return wrapResult ? wrapResult(r) : r
    }
  }
  return Object.freeze(out) as T
}

/** What the wake computation asked of one state at one time: its deadlines, its rows, and what each sweep would issue. */
interface Asked { expiries?: readonly Millis[], rows?: ReturnType<typeof rowsIn>, readonly pending: Map<SweepHandler, readonly string[]> }
const asked = (): Asked => ({ pending: new Map() })

/** The events of a commit, numbered under its commitSeq from `from` on, deep-frozen. */
const eventsOf = (drafts: readonly EventDraft[], seq: Dec, from: number, actId?: string): HolderEvent[] =>
  freezeDeep(drafts.map((e, i) => ({ ...e, eventId: `${seq}.${from + i}`, commitSeq: seq, ...(actId !== undefined ? { actId } : {}) }) as HolderEvent))

const inc = (d: Dec): Dec => (BigInt(d) + 1n).toString()

const releaseOf = (state: Readonly<HolderState>): KeyRelease => (rkid) => {
  if (state.addresses.tombstones.includes(rkid)) return { status: 'retired' }
  if (!Object.hasOwn(state.addresses.keys, rkid)) return { status: 'unknown' }
  const k = state.addresses.keys[rkid]
  return k.retiredAt !== undefined ? { status: 'retired' } : { status: 'live', label: k.label }
}

const isRefusal = (r: unknown): r is Refusal => (r as Refusal)?.ok === false

/** The effect cache with the stored acks' recipients renamed. */
function renameAcks (effects: HolderState['effects'], renames: readonly IdentityRename[]): HolderState['effects'] {
  let out: HolderState['effects'] | null = null
  for (const [d, e] of Object.entries(effects)) {
    let a = e.ack
    if (!a) continue
    for (const r of renames) {
      if (r.from.includes(a.recipient.contactId) && (r.rkids === null || r.rkids.includes(a.recipient.via ?? a.recipient.rkid))) a = { ...a, recipient: { ...a.recipient, contactId: r.to } }
    }
    if (a !== e.ack) (out ??= { ...effects })[d] = { ...e, ack: a }
  }
  return out ?? effects
}

/** Whom a piece of work is toward: the one entry that every id of `ids` names. None where they name several, or
 *  one that is no entry (a member of a group nobody met, a contact removed). */
function toward (state: Readonly<HolderState>, ids: readonly string[]): { contactId?: string } {
  const found = new Set(ids.map((id) => findContact(state, id)?.id))
  const [one] = found
  return found.size === 1 && one !== undefined ? { contactId: one } : {}
}

/** The contact whose relationship holds the tuple of the own key `rkid`, if one does. */
const keyed = (state: Readonly<HolderState>, rkid: string): string | undefined => tupleByRkid(state, rkid)?.rel.contactId

const closedError = (): InfraError => new InfraError('closed', 'the holder was closed')

const checkWhen = (when: unknown): void => {
  if (!Number.isSafeInteger(when) || (when as number) < 0) throw new TypeError(`when must be non-negative integer milliseconds, got ${String(when)}`)
}

// ── internal command form: built-ins may also re-emit and schedule ─────

interface InternalApplied extends Applied {
  /** outbox items re-emitted (already in state, attempt set) */
  emit?: Outbound[]
  /** outbound handed out without an outbox item: acks (receive.ts). It
   *  forces no commit; with nothing else to commit it is released as is */
  release?: Outbound[]
  /** the effect whose acknowledgement this transition makes: its times count into the answer's (#run) */
  acked?: string
  nextDueAt?: Millis
  /** passed through to the caller of #run */
  detail?: unknown
}
/**
 * What `gated`, and nothing else, hands #run beside a def. It is an argument
 * of the call, not a member of a def or of a transition: what a run may do
 * is seen where #run is called.
 *
 * `open` belongs to the life of the call: once close() was called, no commit
 * of the store that belongs to this call begins any more, whichever one it
 * is (the act's own, at the first attempt or after a conflict, or the
 * give-up a repeat runs first). #run asks it at the one place it calls the
 * store's commit (#write). A commit that was already under way stands.
 *
 * `send` is the permission to send, and only the act's own run has it: the
 * clock to read after every preparation (the time `apply` decides at is
 * never earlier), and what to run in the branch of the successful commit,
 * before anything is awaited or announced (the start of the POST; its
 * result is the run's `after`). A run that #run starts on the way, the
 * give-up of a repeat, gets `open` without it.
 */
interface GateRun {
  open: () => void
  send?: { fresh: () => Millis, committed: () => unknown }
}
/** A built-in's end without a commit, lastWhen included, carrying its answer. */
interface Halt { halt: true, detail: unknown }
/** One forming of a resume or a tick: the budget asked of it, where it is not the engine's (`#within`); its time and its
 *  room, set by its forming. */
interface Round { readonly budget?: ResumeBudget, at: Millis, room?: ResumeRoom }
/** How long after a resume the tick is due that finds something to do then (#tickOwed). A later time than the resume's,
 *  because at its own time an app calls the resume alone again; and far enough behind it that one which reads its clock
 *  anew before each of these calls sees a later time too. */
const TICK_AFTER = 1000
/** The pieces of one kind of work, a resume's or a tick's, that are larger than one commit carries: what an engine
 *  knows between the rounds, by pieceKey (`told`: announced). */
type Aside = Map<string, SetAside & { told: boolean }>
/** The events of the pieces a round sets aside: those it found, and those of the round before whose commit was
 *  refused for them. */
const oversized = (aside: Aside, room: ResumeRoom): EventDraft[] =>
  [...[...aside.values()].filter((x) => !x.told), ...room.aside.filter((x) => !aside.has(pieceKey(x.piece)))].map((a) => ({ type: 'work.oversized', ...a.piece }))

interface InternalDef {
  human: boolean
  /** a step that changes nothing commits nothing, whatever the time (an opening step: the resume that follows
   *  raises lastWhen) */
  still?: true
  /** `version`: the store's token of the snapshot */
  prepare?: (ctx: PrepareCtx, input: any, version: string | null) => Promise<unknown>
  apply: (state: Readonly<HolderState>, prepared: Prepared<any>, input: any, when: Millis) => InternalApplied | Refusal | Halt
}

/** What one report does to a state: the state after it and its events, or a refusal. It has nothing else a commit
 *  could carry: no documents, no duties beside the state (a failure handler's are folded in), no timer. */
interface ReportDef { apply: (state: Readonly<HolderState>, report: DeliveryReport, when: Millis) => { state: HolderState, events?: EventDraft[] } | Refusal }

/** Outbound order of one commit: re-emissions, then released acks, then new documents. */
type RunResult = { ok: true, outbound: Outbound[], events: HolderEvent[], nextDueAt?: Millis, detail?: unknown, replayed?: true, after?: unknown, /** the state it left; absent on a replay */ state?: Readonly<HolderState> } | Refusal | Halt

/** A duty's dueAt; absent counts as 0 (due always). */
const dutyDue = (d: Duty): number => (Number.isSafeInteger(d.dueAt) ? d.dueAt as number : 0)

/** Due, and not waiting on a head its handler's awaitHolds denies (none: waits forever). */
const dutyRunnable = (d: Duty, h: DutyHandler, state: Readonly<HolderState>, when: Millis): boolean => {
  if (dutyDue(d) > when) return false
  const awaits = (d as { awaitHead?: unknown }).awaitHead
  return typeof awaits !== 'string' || (h.awaitHolds?.(state, d) ?? false)
}

const isHalt = (r: unknown): r is Halt => (r as Halt)?.halt === true
/** Whether two states are the same object in every member but those named. */
const sameBut = (a: Readonly<HolderState>, b: Readonly<HolderState>, but: readonly string[]): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => but.includes(k) || (a as unknown as Record<string, unknown>)[k] === (b as unknown as Record<string, unknown>)[k])

const actResult = (r: RunResult): ActResult => {
  if (isHalt(r)) throw new Error('engine: an act does not halt')
  return r.ok ? { ok: true, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) } : r
}

interface Policy { backoff: (attempt: number) => number, horizonMs: number, commitAttempts: number, retentionMs: number }

// ── the engine ─────────────────────────────────────────────────────────

class HolderEngine implements Engine {
  readonly registry: Engine['registry']
  /** how the state is read, opened, committed and settled (engine-persistence.ts) */
  readonly #persistence: Persistence
  readonly #ports: Omit<EnginePorts, 'store'>
  /** the ports a preparation sees, rejections typed (InfraError) */
  readonly #keys: KeyProvider
  readonly #log?: Log
  readonly #access?: Access
  readonly #crypto: CryptoHandle
  readonly #entropy: Entropy
  readonly #policy: Policy
  readonly #commands: ReadonlyMap<string, InternalDef>
  readonly #tasks: ReadonlyMap<string, TaskHandler>
  readonly #duties: ReadonlyMap<string, DutyHandler>
  readonly #sweeps: ReadonlyMap<string, SweepHandler>
  readonly #openings: ReadonlyArray<readonly [string, InternalDef]>
  /** the opening steps the resume goes on without where their commit is too large, and when it is due for them again */
  readonly #mayWait: ReadonlyMap<string, Millis>
  readonly #acks: ReadonlyMap<string, AckHandler>
  readonly #failures: ReadonlyMap<string, FailureHandler>
  readonly #ownRetries: ReadonlySet<string>
  readonly #keepKeys: ReadonlyArray<(state: Readonly<HolderState>, when: Millis) => Iterable<string>>
  readonly #released: ReadonlyArray<(state: Readonly<HolderState>, rkids: readonly string[], when: Millis) => HolderState>
  readonly #retain: ReadonlyArray<{ name: string, retain: NonNullable<HolderModule['retain']> }>
  readonly #discard: ReadonlyArray<{ name: string, discard: NonNullable<HolderModule['discard']> }>
  readonly #accepted: ReadonlyArray<NonNullable<HolderModule['accepted']>>
  readonly #alive: ReadonlyArray<NonNullable<HolderModule['alive']>>
  readonly #heeds: ReadonlyArray<(state: Readonly<HolderState>) => boolean>
  readonly #changed: ReadonlyArray<NonNullable<HolderModule['changed']>>
  readonly #withholds: ReadonlyArray<NonNullable<HolderModule['withholds']>>
  readonly #elsewhere: ElsewhereAcks | null
  readonly #deadlines: ReadonlyArray<(state: Readonly<HolderState>) => Iterable<Millis>>
  readonly #builtins: Readonly<Record<Exclude<typeof BUILTIN[number], 'report'>, InternalDef>> & Readonly<{ report: ReportDef }>
  readonly #check?: EngineOptions['check']
  readonly #budget: ResumeBudget | undefined
  readonly #tickBudget: ResumeBudget | undefined
  /** what the engine knows between the rounds of its resumes, and of its ticks */
  readonly #resumes: Aside = new Map()
  readonly #ticks: Aside = new Map()
  /** what a tick would do failed, in the tick or in the question for it: until when no host is told to tick for it
   *  again (#tickAt) */
  #failing: { readonly until: Millis, readonly tick: boolean } | undefined
  readonly #accessFrom?: EngineOptions['accessFrom']
  readonly #gate?: Gate
  readonly #listeners = new Set<CommitListener>()
  #chain: Promise<unknown> = Promise.resolve()
  /** a commit whose outcome is unknown, settled before the next operation */
  #unsettled: Unsettled | null = null
  /** the stock contradicts itself (a rows test stock, engine-rows.ts): set where the damage is found, also
   *  where a caller swallows the error; every later operation rejects `store-damaged`. `oneValue` never sets it */
  #damaged: InfraError | null = null
  /** close() was called: nothing more runs, nothing issued authorizes */
  #closed = false
  /** a resume of this engine completed (and none threw since) */
  #resumed = false
  /** the transport entries this engine issued (RLTP-DEL-6130) */
  readonly #issued = new WeakSet<object>()

  constructor (persistence: PersistenceOf, ports: Omit<EnginePorts, 'store'>, crypto: CryptoHandle, modules: readonly HolderModule[], opts: EngineOptions = {}) {
    if (opts.check !== undefined && typeof opts.check !== 'function') throw new TypeError('check must be a function')
    this.#check = opts.check
    if (opts.accessFrom !== undefined && typeof opts.accessFrom !== 'function') throw new TypeError('accessFrom must be a function')
    this.#accessFrom = opts.accessFrom
    if (opts.gate !== undefined) {
      // every part is read once, checked, and bound to the object it came on. Nothing is looked up again when an
      // act runs, and an object literal, a class instance with private members and a port that keeps its state
      // beside its method all find themselves as `this`
      const g = opts.gate
      if (g === null || typeof g !== 'object') throw new TypeError('gate needs defs, a transport with post, and a clock')
      const gateDefs: unknown = g.defs, transport: unknown = g.transport, now: unknown = g.now
      const post: unknown = transport !== null && typeof transport === 'object' ? (transport as { post?: unknown }).post : undefined
      if (gateDefs === null || typeof gateDefs !== 'object' || typeof post !== 'function' || typeof now !== 'function') {
        throw new TypeError('gate needs defs, a transport with post, and a clock')
      }
      const defs: Record<string, GatedDef> = Object.create(null)
      for (const [name, d] of Object.entries(gateDefs as Record<string, GatedDef>)) {
        const prepare: unknown = d?.prepare, apply: unknown = d?.apply
        if (typeof apply !== 'function' || (prepare !== undefined && typeof prepare !== 'function')) throw new TypeError(`gated act ${name} needs an apply function`)
        defs[name] = Object.freeze({
          ...(typeof prepare === 'function' ? { prepare: prepare.bind(d) as NonNullable<GatedDef['prepare']> } : {}),
          apply: apply.bind(d) as GatedDef['apply'],
        })
      }
      this.#gate = Object.freeze({
        defs: Object.freeze(defs),
        transport: Object.freeze({ post: post.bind(transport) as Transport['post'] }),
        now: now.bind(g) as Gate['now'],
      })
    }
    this.#ports = ports
    this.#crypto = crypto
    this.#entropy = ports.entropy ?? randomEntropy(crypto)
    this.#persistence = persistence({ entropy: this.#entropy, subtle: crypto.subtle })
    this.#budget = opts.resumeBudget ?? budgetOf(this.#persistence.capacity)
    this.#tickBudget = opts.tickBudget ?? budgetOf(this.#persistence.capacity)
    const r = ports.retry ?? {}
    const horizonMs = r.horizonMs ?? ENGINE_DEFAULTS.horizonMs
    const backoff = r.backoff ?? ENGINE_DEFAULTS.backoff
    const commitAttempts = r.commitAttempts ?? ENGINE_DEFAULTS.commitAttempts
    if (!Number.isSafeInteger(horizonMs) || horizonMs < HORIZON_MIN || horizonMs > HORIZON_MAX) throw new RangeError(`retry.horizonMs must be integer ms within [P1D, P90D], got ${horizonMs}`)
    if (typeof backoff !== 'function') throw new RangeError('retry.backoff must be a function')
    for (let n = 1; n <= 3; n++) {
      const d = backoff(n)
      if (typeof d !== 'number' || !Number.isFinite(d) || d < 0) throw new RangeError(`retry.backoff(${n}) must be a finite non-negative number, got ${d}`)
    }
    if (!Number.isSafeInteger(commitAttempts) || commitAttempts < 1) throw new RangeError('retry.commitAttempts must be a positive integer')
    this.#policy = Object.freeze({ backoff, horizonMs, commitAttempts, retentionMs: Math.max(ENGINE_DEFAULTS.retentionMs, horizonMs) })
    const carrierKey = (k: CarrierKey): CarrierKey => Object.freeze({ principal: k.principal, sign: guard(k, ['sign'], 'key-provider').sign })
    const base = guard(ports.keys, ['anchorOf', 'sign', 'agree'], 'key-provider')
    // serviceIdentity (lib 0.13.0) is needed by a founding alone: a provider
    // without it starts, and a founding names what is missing
    const serviceIdentity: KeyProvider['serviceIdentity'] = typeof (ports.keys as Partial<KeyProvider>).serviceIdentity === 'function'
      ? guard(ports.keys, ['serviceIdentity'], 'key-provider').serviceIdentity
      : async () => { throw new InfraError('key-provider', 'key-provider: serviceIdentity is not provided; a founding needs it (lib 0.13.0)') }
    const contentKey: KeyProvider['contentKey'] = typeof (ports.keys as Partial<KeyProvider>).contentKey === 'function'
      ? guard(ports.keys, ['contentKey'], 'key-provider').contentKey
      : async () => { throw new InfraError('key-provider', 'key-provider: contentKey is not provided; a founding needs it (lib 0.13.0)') }
    // sharedConnectMessaging (shared-connect on the holder) is needed by the shared-connect
    // module alone; a provider without it starts, and the module refuses
    // `keys-missing`
    const sharedConnectMessaging: KeyProvider['sharedConnectMessaging'] = typeof (ports.keys as Partial<KeyProvider>).sharedConnectMessaging === 'function'
      ? guard(ports.keys, ['sharedConnectMessaging'], 'key-provider').sharedConnectMessaging
      : undefined
    // loginLogKey (the login at services) is needed by `login.confirm` alone; a provider without it starts, and
    // the confirmation refuses `keys-missing`
    const loginLogKey: KeyProvider['loginLogKey'] = typeof (ports.keys as Partial<KeyProvider>).loginLogKey === 'function'
      ? guard(ports.keys, ['loginLogKey'], 'key-provider').loginLogKey
      : undefined
    this.#keys = Object.freeze({
      anchorOf: base.anchorOf, sign: base.sign, agree: base.agree, serviceIdentity, contentKey,
      carrierPrincipal: guard(ports.keys, ['carrierPrincipal'], 'key-provider', carrierKey).carrierPrincipal,
      ...(sharedConnectMessaging ? { sharedConnectMessaging } : {}),
      ...(loginLogKey ? { loginLogKey } : {}),
    })
    if (ports.log) this.#log = guard(ports.log, ['head', 'at', 'append'], 'log')
    if (ports.access) this.#access = guard(ports.access, ['memberships', 'membership'], 'access')

    const commands = new Map<string, InternalDef>()
    const tasks = new Map<string, TaskHandler>()
    const duties = new Map<string, DutyHandler>()
    const sweeps = new Map<string, SweepHandler>()
    const openings: Array<[string, InternalDef]> = [], mayWait = new Map<string, Millis>()
    const acks = new Map<string, AckHandler>()
    const failures = new Map<string, FailureHandler>()
    const ownRetries = new Set<string>()
    const keepKeys: Array<(state: Readonly<HolderState>, when: Millis) => Iterable<string>> = []
    const released: Array<(state: Readonly<HolderState>, rkids: readonly string[], when: Millis) => HolderState> = []
    const retain: Array<{ name: string, retain: NonNullable<HolderModule['retain']> }> = []
    const discard: Array<{ name: string, discard: NonNullable<HolderModule['discard']> }> = []
    const accepted: Array<NonNullable<HolderModule['accepted']>> = []
    const alive: Array<NonNullable<HolderModule['alive']>> = []
    const heeds: Array<(state: Readonly<HolderState>) => boolean> = []
    const changed: Array<NonNullable<HolderModule['changed']>> = []
    const withholds: Array<NonNullable<HolderModule['withholds']>> = []
    let elsewhere: ElsewhereAcks | null = null
    const deadlines: Array<(state: Readonly<HolderState>) => Iterable<Millis>> = []
    const names = new Set<string>()
    for (const m of modules) {
      if (!m || typeof m.name !== 'string' || !m.name) throw new TypeError('a module needs a name')
      if (names.has(m.name)) throw new Error(`duplicate module ${m.name}`)
      names.add(m.name)
      for (const [name, def] of Object.entries(m.commands ?? {})) {
        if (commands.has(name) || (BUILTIN as readonly string[]).includes(name)) throw new Error(`duplicate command ${name} (module ${m.name})`)
        if (typeof def?.apply !== 'function' || typeof def.human !== 'boolean') throw new TypeError(`command ${name} (module ${m.name}) needs human and apply`)
        // a frozen copy with everything the def carries: `prepare` and `apply` are called on it, so a def that
        // reads its own members through `this` finds them
        commands.set(name, Object.freeze({ ...def }))
      }
      for (const [uri, h] of Object.entries(m.tasks ?? {})) {
        if (!TASK_URI.test(uri)) throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`)
        if (uri === ACK_TYPE) throw new Error(`${uri} is built in: acks take the common path (module ${m.name})`)
        if (tasks.has(uri)) throw new Error(`duplicate task ${uri} (module ${m.name})`)
        if (typeof h?.apply !== 'function' || typeof h.decode !== 'function') throw new TypeError(`task ${uri} (module ${m.name}) needs decode and apply`)
        if (h.proof !== 'absent' && h.proof !== 'required') throw new TypeError(`task ${uri} (module ${m.name}) needs its proof declaration: 'absent' or 'required'`)
        if (h.channel !== undefined && typeof h.channel !== 'function') throw new TypeError(`task ${uri} (module ${m.name}): channel must be a function`)
        if (h.pinned !== undefined && (h.pinned !== true || h.channel !== undefined)) throw new TypeError(`task ${uri} (module ${m.name}): pinned is true or absent, and only under the tuple binding`)
        if (h.anyTuple !== undefined && (h.anyTuple !== true || h.channel !== undefined || h.pinned !== undefined)) throw new TypeError(`task ${uri} (module ${m.name}): anyTuple is true or absent, only under the tuple binding, and not beside pinned`)
        tasks.set(uri, Object.freeze({ ...h }))
      }
      for (const [kind, h] of Object.entries(m.duties ?? {})) {
        if (duties.has(kind)) throw new Error(`duplicate duty ${kind} (module ${m.name})`)
        if (typeof h?.apply !== 'function') throw new TypeError(`duty ${kind} (module ${m.name}) needs apply`)
        if (!Number.isSafeInteger(h.v) || h.v < 1) throw new TypeError(`duty ${kind} (module ${m.name}) needs its version v, a positive integer`)
        if (h.awaitHolds !== undefined && typeof h.awaitHolds !== 'function') throw new TypeError(`duty ${kind} (module ${m.name}): awaitHolds must be a function`)
        duties.set(kind, Object.freeze({ ...h }))
      }
      for (const [name, h] of Object.entries(m.opening ?? {})) {
        if (openings.some(([n]) => n === name) || (BUILTIN as readonly string[]).includes(name)) throw new Error(`duplicate opening step ${name} (module ${m.name})`)
        if (typeof h?.apply !== 'function' || h.human !== false) throw new TypeError(`opening step ${name} (module ${m.name}) needs apply and is not human`)
        if (h.tooLargeAgain !== undefined && !(Number.isSafeInteger(h.tooLargeAgain) && h.tooLargeAgain > 0)) throw new TypeError(`opening step ${name} (module ${m.name}): tooLargeAgain must be a positive number of milliseconds`)
        if (h.tooLargeAgain !== undefined) mayWait.set(name, h.tooLargeAgain)
        openings.push([name, Object.freeze({ ...h, still: true }) as InternalDef])
      }
      for (const [name, h] of Object.entries(m.sweeps ?? {})) {
        if (sweeps.has(name)) throw new Error(`duplicate sweep ${name} (module ${m.name})`)
        if (typeof h?.apply !== 'function' || typeof h.prepare !== 'function' || typeof h.pending !== 'function') throw new TypeError(`sweep ${name} (module ${m.name}) needs pending, prepare and apply`)
        sweeps.set(name, Object.freeze({ ...h }))
      }
      for (const [uri, h] of Object.entries(m.acks ?? {})) {
        if (!TASK_URI.test(uri)) throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`)
        if (acks.has(uri)) throw new Error(`duplicate ack handler ${uri} (module ${m.name})`)
        if (typeof h !== 'function') throw new TypeError(`ack handler ${uri} (module ${m.name}) must be a function`)
        acks.set(uri, h)
      }
      for (const [uri, h] of Object.entries(m.failures ?? {})) {
        if (!TASK_URI.test(uri)) throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`)
        if (failures.has(uri)) throw new Error(`duplicate failure handler ${uri} (module ${m.name})`)
        if (typeof h !== 'function') throw new TypeError(`failure handler ${uri} (module ${m.name}) must be a function`)
        failures.set(uri, h)
      }
      for (const uri of m.ownRetries ?? []) {
        if (!TASK_URI.test(uri)) throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`)
        ownRetries.add(uri)
      }
      if (m.keepKeys !== undefined) {
        if (typeof m.keepKeys !== 'function') throw new TypeError(`keepKeys (module ${m.name}) must be a function`)
        keepKeys.push(m.keepKeys)
      }
      if (m.released !== undefined) {
        if (typeof m.released !== 'function') throw new TypeError(`released (module ${m.name}) must be a function`)
        released.push(m.released)
      }
      if (m.retain !== undefined) {
        if (typeof m.retain !== 'function') throw new TypeError(`retain (module ${m.name}) must be a function`)
        retain.push({ name: m.name, retain: m.retain })
      }
      if (m.discard !== undefined) {
        if (typeof m.discard !== 'function') throw new TypeError(`discard (module ${m.name}) must be a function`)
        discard.push({ name: m.name, discard: m.discard })
      }
      if (m.deadlines !== undefined) {
        if (typeof m.deadlines !== 'function') throw new TypeError(`deadlines (module ${m.name}) must be a function`)
        deadlines.push(m.deadlines)
      }
      if (m.withholds !== undefined) {
        if (typeof m.withholds !== 'function') throw new TypeError(`withholds (module ${m.name}) must be a function`)
        withholds.push(m.withholds)
      }
      if (m.changed !== undefined) {
        if (typeof m.changed !== 'function') throw new TypeError(`changed (module ${m.name}) must be a function`)
        changed.push(m.changed)
      }
      if (m.elsewhere !== undefined) {
        if (typeof m.elsewhere?.admits !== 'function' || typeof m.elsewhere.keep !== 'function') throw new TypeError(`elsewhere (module ${m.name}) must be {admits, keep}`)
        if (elsewhere !== null) throw new Error(`elsewhere is registered twice (module ${m.name})`)
        elsewhere = m.elsewhere
      }
      if (m.accepted !== undefined) {
        if (typeof m.accepted !== 'function') throw new TypeError(`accepted (module ${m.name}) must be a function`)
        accepted.push(m.accepted)
      }
      if (m.alive !== undefined) {
        if (typeof m.alive !== 'function') throw new TypeError(`alive (module ${m.name}) must be a function`)
        alive.push(m.alive)
        if (m.heedsAlive !== undefined && typeof m.heedsAlive !== 'function') throw new TypeError(`heedsAlive (module ${m.name}) must be a function`)
        heeds.push(m.heedsAlive ?? (() => true))
      }
    }
    this.#commands = commands
    for (const name of Object.keys(this.#gate?.defs ?? {})) {
      if (commands.has(name) || (BUILTIN as readonly string[]).includes(name)) throw new Error(`the gated act ${name} is also a command`)
    }
    // an opening step commits as an act under its name: no command and no gated act shares it, whichever module
    // was registered first
    for (const [name] of openings) {
      if (commands.has(name) || Object.hasOwn(this.#gate?.defs ?? {}, name)) throw new Error(`duplicate opening step ${name}: also a command or a gated act`)
    }
    this.#tasks = tasks
    this.#duties = duties
    this.#sweeps = sweeps
    this.#openings = openings
    this.#mayWait = mayWait
    this.#acks = acks
    this.#failures = failures
    this.#ownRetries = ownRetries
    this.#keepKeys = Object.freeze(keepKeys)
    this.#released = Object.freeze(released)
    this.#deadlines = Object.freeze(deadlines)
    this.#retain = Object.freeze(retain)
    this.#discard = Object.freeze(discard)
    this.#accepted = Object.freeze(accepted)
    this.#alive = Object.freeze(alive)
    this.#heeds = Object.freeze(heeds)
    this.#changed = Object.freeze(changed)
    this.#withholds = Object.freeze(withholds)
    this.#elsewhere = elsewhere
    this.#builtins = Object.freeze({ tick: this.#tickDef(), resume: this.#resumeDef(), report: this.#reportDef(), receive: this.#receiveDef() })
    this.registry = Object.freeze({
      commands: Object.freeze([...commands.keys()]),
      tasks: Object.freeze([...tasks.keys()]),
      duties: Object.freeze([...duties.keys()]),
      sweeps: Object.freeze([...sweeps.keys()]),
    })
  }

  // ── loading ──────────────────────────────────────────────────────────

  /** The state last decoded, under its version. A store never reuses a version token (ports.ts, no
   *  ABA), so the same token names the same content: the decoded, frozen state is taken again instead of
   *  decoding the stored JSON once more. Every view and every act reads the whole state, so without it
   *  the cost of each call grows with everything the holder keeps. */
  #decoded: { readonly version: string, readonly state: Readonly<HolderState> } | null = null

  async #read (): Promise<{ state: Readonly<HolderState>, version: string | null }> {
    // the version first: under the token decoded last, the snapshot's state is not read at all, so a store
    // that forms it on access (ports.ts) parses nothing. Only the queue reads and writes the cache, one
    // operation at a time, so it is the same before and after the read
    const kept = this.#decoded
    let got: Awaited<ReturnType<Persistence['read']>>
    try { got = await this.#persistence.read(kept === null ? null : kept.version) } catch (e) { throw this.#noteDamage(e) }
    if (got.hit) return { state: kept!.state, version: got.version }
    // the stored state as the persistence admits it: decoded, validated, deep-frozen (and refused as
    // "the store holds no state" where it is null)
    const state = got.admitted()
    this.#keep(got.version, state)
    return { state, version: got.version }
  }

  /** The one place a state read from the stock becomes the cache: by a read, or handed over by the opening. */
  #keep (version: string | null, state: Readonly<HolderState>): void {
    this.#decoded = version === null ? null : { version, state }
  }

  /** Initialise an empty store with the empty state, or check the stored one decodes. What the opening admitted
   *  under the token it read it at becomes the cache, as a read would have made it: the first read under that
   *  token is a hit, and a stock that moved meanwhile is loaded by its new token as for any read. */
  async load (): Promise<void> {
    const opened = await this.#persistence.open()
    if (opened !== null) this.#keep(opened.version, opened.state)
  }

  // ── the queue ────────────────────────────────────────────────────────

  /** The error as it is; a `store-damaged` locks the engine first (#damaged). */
  #noteDamage (e: unknown): unknown {
    if (e instanceof InfraError && e.code === 'store-damaged' && this.#damaged === null) this.#damaged = e
    return e
  }

  #lockedError (): InfraError {
    return new InfraError('store-damaged', 'the stock is damaged; this engine runs nothing more', { cause: this.#damaged })
  }

  #enqueue<T> (fn: () => Promise<T>): Promise<T> {
    if (this.#closed) return Promise.reject(closedError())
    const p = this.#chain.then(async () => {
      if (this.#closed) throw closedError()
      if (this.#damaged !== null) throw this.#lockedError()
      await this.#settle()
      return fn()
    })
    this.#chain = p.then(() => undefined, () => undefined)
    return p
  }

  async #settle (): Promise<void> {
    const u = this.#unsettled
    if (!u) return
    // a read that throws leaves the commit unsettled: the waiting call fails before it runs, the next one settles
    let landed: boolean
    try { landed = await this.#persistence.settle(u, () => this.#read()) } catch (e) { throw this.#noteDamage(e) }
    // decided: taken out before anything else runs, then announced once (a listener's failure or a call it
    // starts finds nothing unsettled)
    this.#unsettled = null
    if (landed) this.#announce(u.commitSeq, u.events)
  }

  #announce (commitSeq: Dec, events: HolderEvent[]): void {
    for (const l of [...this.#listeners]) {
      // a listener's failure (throw or rejection) neither undoes nor blocks the commit
      try {
        const r: unknown = l({ commitSeq, events })
        if (r !== null && typeof r === 'object' && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(undefined, () => undefined)
      } catch { /* dropped */ }
    }
  }

  /**
   * The one place #run calls the store's commit. For a run that belongs to
   * a gated call the engine is asked first whether it is open, after
   * everything that is prepared and checked before the store is called (the
   * `check` hook included) and with nothing between the answer and the
   * call: closed, the run ends `closed` and the store is not called. That
   * question stands outside the catch: a commit that throws has an unknown
   * outcome, a commit that never began has none.
   */
  async #write (version: string | null, candidate: Candidate, pending: Omit<Unsettled, 'proof'>, gate?: GateRun): Promise<Awaited<ReturnType<Store['commit']>>> {
    // everything before the commit, everything that waits included; then the question and the call with nothing
    // between them. `oneValue` prepares synchronously and is not awaited: an await there would put a turn of
    // the microtask queue between `check` and the commit (engine-store-calls.test.mjs, "closed in a microtask
    // queued by check"). `rows` prepares with waits (a digest, a read of the store), awaited here, before the
    // question; whatever close() did meanwhile, the question below sees it
    let write: PreparedWrite
    try {
      const w = this.#persistence.prepareWrite(version, candidate)
      write = w instanceof Promise ? await w : w
    } catch (e) { throw this.#noteDamage(e) }
    if (gate) gate.open()
    let res: Awaited<ReturnType<Store['commit']>>
    try { res = await write.commit() } catch (e) {
      // nothing of it stands: no outcome to settle
      if (e instanceof WriteRefused) throw this.#noteDamage(e.error)
      this.#unsettled = { proof: write.proof, ...pending }
      throw new InfraError('unknown-commit-outcome', undefined, { cause: e })
    }
    // the state just written, under its new token: the next read takes it without reading the store's copy.
    // The candidate's snapshot (Candidate, engine-persistence.ts) is taken here and only here, once the commit
    // answered `ok`; where it throws, the commit stands and the next read loads the stock
    if (res.ok) {
      try { this.#decoded = { version: res.version, state: candidate.snapshot() } } catch { this.#decoded = null }
    }
    return res
  }

  // ── the four steps ───────────────────────────────────────────────────

  /** `input` is already bound (bindInput); `inputHash` its journal hash for human acts. */
  async #run (def: InternalDef, op: CommitOp, input: unknown, when: Millis, actId?: string, inputHash?: string, gate?: GateRun): Promise<RunResult> {
    /** a replay's give-up work (below): its timer, carried to the replay's answer */
    let replayWake: Millis | undefined
    /** give-ups a replay ran: each moves at least one of its finitely many
     *  journaled documents to failed, so they are bounded by that number */
    let gaveUp = 0
    for (let attempt = 1; attempt <= this.#policy.commitAttempts; attempt++) {
      // 1 — snapshot, when
      const { state, version } = await this.#read()
      let at = Math.max(when, state.lastWhen)
      if (def.human && Object.hasOwn(state.acts, actId!)) {
        const rec = state.acts[actId!]
        // for a gated run: an entry that is not a gated act's stands under the id (an app's act, from a journal
        // written before the prefix was kept). It is not this act's, and not another decision either
        if (gate && !rec.inputHash.startsWith(GATED_PREFIX)) return { ok: false, code: 'actid-foreign' }
        if (rec.inputHash !== inputHash) return { ok: false, code: 'actid-conflict' }
        const events: HolderEvent[] = structuredClone(rec.events) as HolderEvent[]
        // the act's documents are handed out again only while live; one past
        // its sender lifetime or the horizon is given up first, in an
        // operation of its own on the engine's one commit path (as resume's
        // give-up: Delivery 6110, 6115), and is never handed out — the
        // journal's events are not announced again
        const live: string[] = []
        const expired: string[] = []
        for (const d of rec.outboundDigests) {
          const it = this.#itemOf(state, d)
          // (an adopted item is no act's document: the codec and the invariants refuse a state that says so)
          if (it.adopted === true) continue
          const t = triasOf(it)
          if (t === 'delivered' || t === 'failed') continue
          if (this.#giveUp(it, at)) expired.push(d); else live.push(d)
        }
        if (expired.length) {
          // a commit of its own, and one of this call: under the same rule for a closed engine, without the
          // permission to send
          const g = await this.#run(this.#giveUpDef(), { kind: 'resume' }, expired, at, undefined, undefined, gate ? { open: gate.open } : undefined)
          if (!isHalt(g) && g.ok && g.nextDueAt !== undefined) replayWake = replayWake === undefined ? g.nextDueAt : Math.min(replayWake, g.nextDueAt)
          // re-read: the act's documents as the give-up left them, outside
          // the CAS budget (no conflict happened); bounded by the act's documents
          if (gaveUp++ <= rec.outboundDigests.length) attempt--
          continue
        }
        // the timer as the act named it: the next attempt of its live documents
        // (and a give-up's own timer), so a repeat answers as the act did
        const soon = (t: Millis | null | undefined): void => { if (t !== undefined && t !== null) replayWake = replayWake === undefined ? t : Math.min(replayWake, t) }
        for (const d of live) { const it = this.#itemOf(state, d); soon(it.nextAttemptAt); soon(notAfterOf(it, this.#policy.horizonMs)) }
        return { ok: true, replayed: true, outbound: live.map((d) => this.#outboundOf(state, d)), events: freezeDeep(events), ...(replayWake !== undefined ? { nextDueAt: replayWake } : {}) }
      }
      // 2 — prepare, bound to this snapshot
      const ctx: PrepareCtx = Object.freeze({
        snapshot: state, keys: this.#keys, entropy: this.#entropy, access: this.#access ?? this.#accessFrom?.(state), log: this.#log,
        crypto: this.#crypto, when: at, release: releaseOf(state),
      })
      const value = def.prepare ? await def.prepare(ctx, input, version) : undefined
      const prepared: Prepared = Object.freeze({ value, version, commitSeq: state.commitSeq })
      // a gated run decides at the time after its preparation, never at the one before it
      if (gate?.send) at = Math.max(at, gate.send.fresh())
      // 3 — apply, assemble, CAS
      const r = def.apply(state, prepared, input, at)
      if (isHalt(r)) return r
      if (isRefusal(r)) {
        const refusal: Refusal = { ok: false, code: r.code, ...(r.ref !== undefined ? { ref: r.ref } : {}) }
        if (!r.latch) return refusal
        // the Encounter latch exception: the latch and lastWhen commit, nothing else
        checkLatch(state, r.latch, at)
        const seq = inc(state.commitSeq)
        const next: HolderState = { ...r.latch, commitSeq: seq, lastWhen: at }
        const candidate = this.#persistence.admit(state, next)   // validates; an invalid next state throws here
        if (this.#check) this.#check(state, next, op.kind === 'act' ? { ...op, events: [] } : op)
        const res = await this.#write(version, candidate, { commitSeq: seq, events: [] }, gate)
        if (!res.ok) continue
        this.#announce(seq, [])
        return refusal
      }
      const drafts = r.outbound ?? []
      // an opening step settles the state and nothing else: it writes no act into the journal and hands nothing
      // over (checked here, before anything is written)
      if (def.still === true && (r.state.acts !== state.acts || drafts.length > 0 || (r.emit ?? []).length > 0 || (r.release ?? []).length > 0)) throw new Error('engine: an opening step wrote the act journal or handed something over')
      // what the commit changes in what a module derives (HolderModule.changed), said with it
      const eventDrafts = [...(r.events ?? []), ...this.#derived(state, r.state)]
      const newDuties = r.duties ?? []
      const emit = r.emit ?? []
      const release = r.release ?? []
      // the documents the transition ends (Applied.close)
      const closed: Record<string, OutboxItem> = {}
      for (const d of (r as Applied).close ?? []) {
        const it = Object.hasOwn(r.state.outbox, d) ? r.state.outbox[d] : undefined
        if (it === undefined || Object.hasOwn(closed, d) || triasOf(it) === 'delivered' || triasOf(it) === 'failed') throw new Error(`engine: ${d} cannot be closed (not in the outbox, terminal, or named twice)`)
        const { nextAttemptAt: _, ...rest } = it
        closed[d] = { ...rest, history: [...it.history, { status: 'failed', at, reason: 'task-expired' }] }
        eventDrafts.push({ type: 'delivery.status', digest: d, threadId: it.threadId, status: 'failed' })
      }
      // resume computes its own timer; every other operation names the duty
      // work it opened or unblocked, the app's cue to call resume
      // (on the state with the documents closed: each has its retention deadline from this commit on; and with the
      // renames followed in the acks, one of which may stand set aside)
      const effects = r.renames?.length ? renameAcks(r.state.effects, r.renames) : r.state.effects
      const left: HolderState = Object.keys(closed).length || effects !== r.state.effects ? { ...r.state, effects, outbox: { ...r.state.outbox, ...closed } } : r.state
      const due = r.nextDueAt ?? (def === this.#builtins.resume ? undefined : this.#wake(state, left, newDuties, at))
      // (a resume, and an opening step, which is part of one, say AT_ONCE to `resume`, which knows the caller's time)
      const wake = due === AT_ONCE && def !== this.#builtins.resume && def.still !== true ? at : due
      const extra = { ...(wake !== undefined ? { nextDueAt: wake } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) }
      if (!def.human && r.state === state && !r.renames?.length && (at === state.lastWhen || def.still === true) && !drafts.length && !eventDrafts.length && !newDuties.length && !emit.length) {
        return { ok: true, outbound: [...release], events: [], ...extra, state }
      }
      const seq = inc(state.commitSeq)
      const events = eventsOf(eventDrafts, seq, 0, def.human ? actId : undefined)
      const outbound: Outbound[] = drafts.map((o) => ({ digest: o.digest, envelope: o.envelope, type: o.type, threadId: o.threadId, recipient: o.recipient, attempt: 1 }))
      const outbox: Record<string, OutboxItem> = { ...r.state.outbox, ...closed }
      for (const [i, o] of outbound.entries()) {
        if (Object.hasOwn(outbox, o.digest)) throw new Error(`engine: outbound ${o.digest} is already in the outbox`)
        const life = drafts[i].expiresAt
        if (life !== undefined && (!Number.isSafeInteger(life) || life <= at)) throw new Error(`engine: outbound ${o.digest} expires at ${life}, not after ${at}`)
        outbox[o.digest] = {
          type: o.type, threadId: o.threadId, recipient: o.recipient, envelope: o.envelope, attempt: 1,
          history: [{ status: 'submitted', at, attempt: 1 }], nextAttemptAt: dueAt(at, this.#policy.backoff(1)),
          ...(life !== undefined ? { expiresAt: life } : {}),
        }
      }
      const duties: Record<string, Duty> = { ...r.state.duties }
      for (const d of newDuties) {
        if (Object.hasOwn(duties, d.id)) throw new Error(`engine: duty ${d.id} already exists`)
        duties[d.id] = d
      }
      const acts = def.human
        ? { ...r.state.acts, [actId!]: { actId: actId!, inputHash: inputHash!, commitSeq: seq, outboundDigests: outbound.map((o) => o.digest), events: events as JournaledEvent[], at } }
        : r.state.acts
      const next: HolderState = { ...r.state, effects, commitSeq: seq, lastWhen: at, outbox, duties, acts }
      const candidate = this.#persistence.admit(state, next)   // validates; an invalid next state is a programming error
      // the timer for what this commit issues, whichever operation it is of (a resume's duties and sweeps issue
      // documents too): each document's first retry or its send deadline, whichever comes first, and the same of the
      // acknowledgement, beside the duty work the module's state opened
      let full = wake
      const soon = (t: Millis | null | undefined): void => { if (t !== undefined && t !== null) full = full === undefined ? t : Math.min(full, t) }
      for (const o of outbound) { soon(outbox[o.digest].nextAttemptAt); soon(notAfterOf(outbox[o.digest], this.#policy.horizonMs)) }
      if (r.acked !== undefined) { const a = effects[r.acked].ack!; soon(a.nextAttemptAt); soon(ackNotAfterOf(a, this.#policy.horizonMs)) }
      // (a tick and a resume ask that of what they left when they end; an opening step is part of a resume)
      const owed = def !== this.#builtins.resume && def !== this.#builtins.tick && def.still !== true && this.#madeOver(state, next, at, full)
      if (this.#check) {
        const d = (r.detail ?? {}) as { disposition?: string, digest?: string, type?: string, ref?: string, rkid?: string, fulfilled?: string[] }
        const pick = <K extends keyof typeof d>(k: K) => (d[k] !== undefined ? { [k]: d[k] } : {})
        this.#check(state, next,
          op.kind === 'receive' ? { kind: 'receive', ...pick('disposition'), ...pick('digest'), ...pick('type'), ...pick('ref'), ...pick('rkid') }
            : op.kind === 'resume' ? { kind: 'resume', fulfilled: d.fulfilled ?? [] }
              : op.kind === 'act' ? { ...op, events, ...(r.detail !== undefined ? { detail: r.detail } : {}) } : op)
      }
      const res = await this.#write(version, candidate, { commitSeq: seq, events, ...(def.human ? { actId } : {}) }, gate)
      if (!res.ok) continue
      // the commit landed, in this branch and no other: a gated act starts its POST here, before anything is
      // awaited and before any listener runs
      const after = gate?.send ? { after: gate.send.committed() } : {}
      const tick = this.#tickAt(owed, at, at)
      if (tick !== undefined) full = full === undefined ? tick : Math.min(full, tick)
      const fullExtra = { ...(full !== undefined ? { nextDueAt: full } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) }
      // 4 — release
      this.#announce(seq, events)
      return { ok: true, outbound: [...emit, ...release, ...outbound], events, ...fullExtra, ...after, state: next }
    }
    throw new InfraError('commit-conflict', `no commit after ${this.#policy.commitAttempts} attempts`)
  }

  /** What a transition changes in what a module derives (HolderModule.changed), as events beside its own. */
  #derived (before: Readonly<HolderState>, after: Readonly<HolderState>): EventDraft[] {
    if (after.own === before.own && after.contacts === before.contacts && after.relationships === before.relationships && after.outbox === before.outbox) return []
    return this.#changed.flatMap((f) => f(before, after))
  }

  /** Whether an act, a receipt or a report made something over at once: of a contact removed, or in the row of a piece
   *  that a tick had set aside. Not asked where the operation names its own time anyway (`due`). */
  #madeOver (before: Readonly<HolderState>, after: Readonly<HolderState>, at: Millis, due: Millis | undefined, ask = (st: Readonly<HolderState>) => this.#tickOwed(st, at)): boolean | 'fails' {
    if (due !== undefined && due <= at) return false
    const owed = ask(after)
    return owed !== false && ask(before) !== false ? false : owed
  }

  /**
   * The reports, applied in order at one time and committed together: the state, each report's answer and the events
   * are those of as many commits of one report each. `report` is this with one report. Every step starts from the very
   * snapshot a commit of the step before would have left (`steppedTo`: canonical, validated, frozen) but for its
   * commitSeq, which is the stored one: so a step is applied, judged by the `check` hook and asked for its time as a
   * commit of its own is. One commit has one commitSeq, and the events count on under it. Whether a tick has something
   * to do is asked once, of the state the commit leaves: what one report made over and a later one undid is no reason
   * to call a tick, so that alone, which single reports would have said, is not said.
   *
   * Nor is a waiting reason that a later report of the batch overtakes (`overtaken`): it is answered and changes
   * nothing, so no module derives an event from it. With that every report of a batch changes nothing on the state
   * the batch left (an outcome is taken once, and the reason that stands is the last), so a batch handed in again
   * after a commit of unknown outcome announces nothing again, and nobody has to remember what was handed in.
   *
   * The `check` hook sees every step, and beside them the commit itself, from the state read to the state written,
   * where more than one step changed something. A throw of either ends the batch with nothing committed; it is not
   * divided as for a size: a check says that a transition is wrong, not that it is large.
   *
   * What a commit cannot carry is not divided behind the caller's back: where the persistence refuses the commit as
   * too large, the batch is formed again with the first half of the reports, down to one, and the answer has as many
   * results as reports were taken. Which numbers fit has no order: a later report can make the commit smaller (a star's
   * `delivered` takes its envelope away), so where the first alone is refused too, the numbers up to `REPORT_SEARCH_MAX`
   * not tried yet are tried, from the largest down, and the first that fits is taken. Where each of them and of the
   * halves was refused on one and the same stock, it throws `store-capacity` exactly where these are all numbers from
   * one to all, and `batch-search-limit` where a number was not tried, since that one may fit. Where another opening moved
   * the stock meanwhile, what was refused before is tried again, the halves too, a limited number of times
   * (`commitAttempts`, then `commit-conflict`). The numbers share one walk over the reports (#reportWalk), so n reports
   * of which no number fits are applied a few times and not once for each number (but where a failure handler ran
   * between two reasons: then once for each number at most, see there). What is done for each number is its commit, admitted from the stock with every document it changes; on one stock there are at most
   * `REPORT_SEARCH_MAX` of them and the halves above it.
   */
  async #runReports (reports: readonly DeliveryReport[], when: Millis): Promise<ActResult[]> {
    let taken = reports.length
    /** the numbers of reports refused as too large on the stock of `refusedOn` */
    const refused = new Set<number>()
    let refusedOn: string | null = null, halving = true
    /** the numbers the halving tried: all, a half, … one */
    const halves = new Set<number>()
    /** the reports applied to the state `walked`: what one number of them needed is there for the others */
    let walk: ReportWalk | null = null, walked: Readonly<HolderState> | null = null
    for (let attempt = 1; attempt <= this.#policy.commitAttempts; attempt++) {
      const { state, version } = await this.#read()
      const at = Math.max(when, state.lastWhen)
      const seq = inc(state.commitSeq)
      if (walk === null || walked !== state) { walk = this.#reportWalk(state, reports, at); walked = state }
      let part: WalkedReports
      try {
        // after the halving, where a reason is overtaken: whether a number is too large is asked of the state it would
        // leave first, since its steps would have to be applied again. What is not refused here is decided below
        const left = halving ? null : walk.leaves(taken)
        if (left !== null) {
          try { await this.#persistence.prepareWrite(version, this.#persistence.admit(state, { ...left, commitSeq: seq })) } catch (e) { throw this.#noteDamage(e) }
        }
        part = walk.first(taken)
        if (part.left !== state) {
          const written: HolderState = { ...part.left, commitSeq: seq }
          // (formed already where the last report was applied for this number, and changed something)
          const candidate = part.candidate ?? this.#persistence.admit(state, written)
          if (this.#check && part.changes > 1) this.#check(state, written, { kind: 'report' })
          const res = await this.#write(version, candidate, { commitSeq: seq, events: freezeDeep(part.events) })
          if (!res.ok) { refused.clear(); continue }
        }
      } catch (e) {
        if (!(e instanceof OverCapacity)) throw e
        // what was refused on another stock says nothing of this one; the halving ends by itself, so that only after
        // it a stock that moved counts as a conflict
        const moved = refused.size > 0 && refusedOn !== version
        if (moved) refused.clear()
        refused.add(taken)
        refusedOn = version
        if (!(moved && !halving)) attempt--
        if (halving) halves.add(taken)
        if (taken === 1) halving = false
        if (halving) { taken = Math.ceil(taken / 2); continue }
        taken = reports.length
        while (refused.has(taken) || (taken > REPORT_SEARCH_MAX && !halves.has(taken))) taken--
        if (taken === 0) {
          throw refused.size === reports.length
            ? e
            : new InfraError('batch-search-limit', `no number of reports up to ${REPORT_SEARCH_MAX} fits one commit, nor do all ${reports.length}, a half, a quarter, …; at least one other number was not tried`, { cause: e })
        }
        continue
      }
      const { steps, left: cur, events: all } = part
      // Whether a tick has something to do now is asked once a batch, of the state the commit left. Only where it has
      // is the report looked for that made it so, which names the time as it would have alone. (A state is asked of as a
      // commit leaves it, with that commit's number)
      const asks = new Map<Readonly<HolderState>, boolean | 'fails'>()
      const owed = (st: Readonly<HolderState>): boolean | 'fails' => {
        let is = asks.get(st)
        if (is === undefined) asks.set(st, is = this.#tickOwed(st === state ? st : { ...st, commitSeq: seq }, at))
        return is
      }
      const over = cur !== state && !steps.every((s) => isRefusal(s) || s.left === undefined || (s.due !== undefined && s.due <= at)) && owed(cur) !== false
      const results = steps.map((s): ActResult => {
        if (isRefusal(s)) return s
        const tick = over && s.met && s.left ? this.#tickAt(this.#madeOver(s.met, s.left, at, s.due, owed), at, at) : undefined
        const due = tick === undefined ? s.due : Math.min(s.due ?? Infinity, tick)
        return { ok: true, outbound: [], events: s.events, ...(due !== undefined ? { nextDueAt: due } : {}) }
      })
      if (cur !== state) this.#announce(seq, all)
      return results
    }
    throw new InfraError('commit-conflict', `no commit after ${this.#policy.commitAttempts} attempts`)
  }

  /**
   * The reports applied in order to one stock, for any number of them from the front. `first(k)`: the steps of the
   * first k, the state they leave and their events are those of k reports that stand alone. What the step before left
   * is where the next begins, so a number asked for after another applies only what the other had not. One thing makes
   * the front depend on the number: a waiting reason is passed over where a later report among the k overtakes it.
   * Where a report was passed over and now is not, or the other way round, it and all behind it are applied again.
   *
   * With many such reasons that would be nearly every report for every number. So `leaves(k)` gives the state alone,
   * every report applied once for all numbers: a reason that overtakes another is applied to the state without that
   * one, the document (or the acknowledgement) as it was before it. That is the state of `first(k)`: between the two
   * no report names the document, and a report changes its own document and nothing else, but where a failure handler
   * ran. What a handler read is not known here: where one ran between two such reasons, `leaves` is null for every
   * number that has both, and `first` walks for it. Null too where no reason is overtaken, and where the state differs
   * from the stock in no row. The states are formed up to the largest number asked for, each once, and never by a
   * walk of `first`: so a number asked for costs one walk of its own length at most.
   */
  #reportWalk (state: Readonly<HolderState>, reports: readonly DeliveryReport[], at: Millis): ReportWalk {
    const seq = inc(state.commitSeq)
    interface Walked {
      readonly passed: boolean
      readonly step: ReportStep
      /** what stands after it: as the next report meets it (`stepped`), or as it left it */
      state: Readonly<HolderState>
      stepped: boolean
      /** what has been asked of that state */
      readonly was: Asked
      /** the events and the changes up to it */
      readonly said: number, readonly changes: number
    }
    const done: Walked[] = []
    const all: HolderEvent[] = []
    /** the state as a commit would have left it, which the next step meets */
    const settle = (w: Walked): void => {
      if (w.stepped || isRefusal(w.step) || w.step.met === undefined) return
      w.state = w.step.left = steppedTo(w.step.met, w.state as HolderState).state
      w.stepped = true
    }
    const first = (k: number): WalkedReports => {
      const past = overtaken(state, reports, k)
      let same = 0
      while (same < done.length && same < k && (isRefusal(done[same].step) || done[same].passed === past.has(same))) same++
      if (same < k) { done.length = same; all.length = done.at(-1)?.said ?? 0 }
      let candidate: Candidate | undefined
      for (let i = done.length; i < k; i++) {
        const before = done.at(-1)
        if (before) settle(before)
        const cur = before?.state ?? state, was = before?.was ?? asked(), changes = before?.changes ?? 0
        const report = reports[i], passed = past.has(i)
        const r = this.#builtins.report.apply(cur, report, at)
        if (isRefusal(r)) { done.push({ passed, step: { ok: false, code: r.code }, state: cur, stepped: true, was, said: all.length, changes }); continue }
        if (passed) { done.push({ passed, step: { events: [] }, state: cur, stepped: true, was, said: all.length, changes }); continue }
        const drafts = [...(r.events ?? []), ...this.#derived(cur, r.state)]
        const is = asked()
        const wake = this.#wake(cur, r.state, [], at, was, is)
        const due = wake === AT_ONCE ? at : wake
        // (a report that changes nothing commits a raised time, as every operation does)
        if (r.state === cur && at === cur.lastWhen && !drafts.length) { done.push({ passed, step: { events: [], due }, state: cur, stepped: true, was, said: all.length, changes }); continue }
        const next: HolderState = { ...r.state, commitSeq: seq, lastWhen: at }
        const after: HolderState = { ...next, commitSeq: state.commitSeq }
        // the next step starts from the same facts: what it meets is `r.state` in canonical order, where its time was not raised
        const w: Walked = { passed, step: { events: [], due, met: cur, left: after }, state: after, stepped: false, was: r.state !== cur && cur.lastWhen === at ? is : asked(), said: all.length + drafts.length, changes: changes + 1 }
        // validates; an invalid next state is a programming error or a report that is none. The last of the k is
        // stepped to only where more are asked for
        if (i === k - 1) candidate = this.#persistence.admit(state, next)
        else settle(w)
        if (this.#check) this.#check(cur, next, { kind: 'report', status: report.status })
        const events = eventsOf(drafts, seq, all.length)
        all.push(...events)
        done.push({ ...w, step: { ...w.step as object, events } as ReportStep })
      }
      const last = k > 0 ? done[k - 1] : undefined
      return { steps: done.slice(0, k).map((w) => w.step), left: last?.state ?? state, events: all.slice(0, last?.said ?? 0), changes: last?.changes ?? 0, candidate }
    }

    /** the states the first 0, 1, 2, … reports leave, as a commit would have left them: as many as were asked for */
    const fronts = [state]
    /** for each waiting reason up to there, the state it was applied to */
    const met = new Map<number, Readonly<HolderState>>()
    let past: ReadonlySet<number> = new Set()
    /** the last failure handler up to there, and whether one stands between two reasons of which the later overtakes */
    let ran = -1, read = false
    const extendTo = (k: number): void => {
      for (let i = fronts.length - 1; i < k && !read; i++) {
        const cur = fronts[i], report = reports[i], now = overtaken(state, reports, i + 1)
        const over = [...now].find((x) => !past.has(x))
        past = now
        if (over !== undefined && ran > over) { read = true; break }
        const base = over === undefined ? cur : waitingAs(cur, met.get(over)!, report.digest)
        met.set(i, base)
        const r = this.#builtins.report.apply(base, report, at)
        if (report.status === 'failed' && Object.hasOwn(cur.outbox, report.digest) && this.#failures.has(cur.outbox[report.digest].type)) ran = i
        fronts.push(isRefusal(r) || (r.state === cur && at === cur.lastWhen) ? cur : steppedTo(cur, { ...r.state, commitSeq: state.commitSeq, lastWhen: at }).state)
      }
    }
    return {
      first,
      leaves: (k) => {
        if (overtaken(state, reports, reports.length).size === 0) return null
        extendTo(k)
        if (k >= fronts.length) return null
        const left = fronts[k]
        return left.lastWhen === state.lastWhen && !differ(state, left) ? null : left
      },
    }
  }

  /** The work an operation opened or unblocked: its duty work (#dutyWake),
   *  or AT_ONCE where a sweep's pending keys gained one. */
  /** Every time at which tick's expiry and retention change `state`: the
   *  engine's own and the modules' `deadlines` (the timer contract). */
  #expiries (state: Readonly<HolderState>): Millis[] {
    const retention = this.#policy.retentionMs
    const out: Millis[] = []
    for (const p of Object.values(state.prompts)) if (p.expiresAt !== undefined) out.push(p.expiresAt)
    for (const e of Object.values(state.effects)) out.push(e.expiresAt)
    for (const a of Object.values(state.acts)) { const end = actEnd(state, a, retention); if (end !== Infinity) out.push(end) }
    for (const it of Object.values(state.outbox)) {
      const t = triasOf(it)
      if ((t === 'delivered' || t === 'failed') && it.history.length) out.push(it.history[it.history.length - 1].at + retention)
    }
    for (const k of Object.values(state.addresses.keys)) out.push(k.lastShown + retention)
    for (const f of this.#deadlines) for (const t of f(state)) out.push(t)
    return out.filter((t) => Number.isSafeInteger(t))
  }

  /** The earliest of these deadlines after `when`, among those `only` admits. */
  #nextExpiry (expiries: readonly Millis[], when: Millis, only: (t: Millis) => boolean = () => true): Millis | undefined {
    let next: Millis | undefined
    for (const t of expiries) if (t > when && only(t) && (next === undefined || t < next)) next = t
    return next
  }

  /** `was`, `is`: what has been asked of `before` and of `after` at this time, read and filled in here */
  #wake (before: Readonly<HolderState>, after: Readonly<HolderState>, added: readonly Duty[], when: Millis, was: Asked = asked(), is: Asked = asked()): Millis | undefined {
    const d0 = this.#dutyWake(before, after, added, when)
    // a deadline the commit introduced (a prompt opened, an act started, …)
    const had = before === after ? null : new Set(was.expiries ??= this.#expiries(before))
    const x = had === null ? undefined : this.#nextExpiry(is.expiries ??= this.#expiries(after), when, (t) => !had.has(t))
    const d = d0 === undefined ? x : x === undefined ? d0 : Math.min(d0, x)
    if (d === AT_ONCE || before === after) return d
    // a piece a resume set aside whose rows this commit changed may fit now (one of a tick: #tickOwed)
    const capacity = this.#persistence.capacity
    if (capacity && this.#resumes.size) {
      const had = was.rows ??= rowsIn(before), has = is.rows ??= rowsIn(after)
      for (const a of this.#resumes.values()) if (moved(a, had, has, capacity)) return AT_ONCE
    }
    const pending = (sw: SweepHandler, state: Readonly<HolderState>, of: Asked): readonly string[] => {
      let keys = of.pending.get(sw)
      if (keys === undefined) of.pending.set(sw, keys = sw.pending(state, when))
      return keys
    }
    for (const sw of this.#sweeps.values()) {
      // a sweep whose declared inputs are untouched (by reference) cannot have new pending keys
      if (sw.reads && sw.reads.every((k) => before[k] === after[k])) continue
      const had = new Set(pending(sw, before, was))
      if (pending(sw, after, is).some((k) => !had.has(k))) return AT_ONCE
    }
    return d
  }

  /** The duty work an operation opened or unblocked: over the duties that
   *  are new, changed, or runnable now but not before, AT_ONCE where one
   *  is runnable now, else the earliest future dueAt; undefined where none. */
  #dutyWake (before: Readonly<HolderState>, after: Readonly<HolderState>, added: readonly Duty[], when: Millis): Millis | undefined {
    let wake: Millis | undefined
    for (const d of [...Object.values(after.duties), ...added]) {
      const h = this.#duties.get(d.kind)
      if (!h || d.v !== h.v) continue
      const prev = Object.hasOwn(before.duties, d.id) ? before.duties[d.id] : undefined
      const runnable = dutyRunnable(d, h, after, when)
      if (prev !== undefined && jcs(prev) === jcs(d) && (!runnable || dutyRunnable(prev, h, before, when))) continue
      const t = runnable ? AT_ONCE : dutyDue(d) > when ? dutyDue(d) : undefined
      if (t !== undefined) wake = wake === undefined ? t : Math.min(wake, t)
    }
    return wake
  }

  /** The failure handlers of the items `digests` (each just turned
   *  failed), in order, on `state`; their duties folded into the state. */
  #failed (state: HolderState, digests: readonly string[], when: Millis): { state: HolderState, events: EventDraft[] } {
    let cur = state
    const events: EventDraft[] = []
    for (const digest of digests) {
      const h = this.#failures.get(cur.outbox[digest].type)
      if (!h) continue
      const r = h(cur, digest, when, { backoff: this.#policy.backoff })
      if (r.state.effects !== cur.effects) throw new Error(`engine: the failure handler of ${cur.outbox[digest].type} wrote the effect cache`)
      if (r.outbound?.length) throw new Error(`engine: the failure handler of ${cur.outbox[digest].type} issued documents; it opens duties`)
      cur = r.state
      events.push(...(r.events ?? []))
      if (r.duties?.length) {
        const duties = { ...cur.duties }
        for (const d of r.duties) if (!Object.hasOwn(duties, d.id)) duties[d.id] = d
        cur = { ...cur, duties }
      }
    }
    return { state: cur, events }
  }

  /** The give-up of the outbox items named (a replay found them due, see
   *  #run): as resume's, the failed step, the status event, the failure
   *  handlers in the same transaction; items no longer due are left alone. */
  #giveUpDef (): InternalDef {
    const giveUp = (it: Readonly<OutboxItem>, when: Millis) => this.#giveUp(it, when)
    const failed = (st: HolderState, digests: readonly string[], when: Millis) => this.#failed(st, digests, when)
    return {
      human: false,
      apply (state, _p, digests: string[], when) {
        const outbox: Record<string, OutboxItem> = { ...state.outbox }
        const events: EventDraft[] = []
        const gave: string[] = []
        for (const d of digests) {
          const it = state.outbox[d]
          const t = triasOf(it)
          if (t === 'delivered' || t === 'failed') continue
          const why = giveUp(it, when)
          if (!why) continue
          const { nextAttemptAt: _, ...rest } = it
          outbox[d] = { ...rest, history: [...rest.history, { status: 'failed', at: when, reason: why }] }
          events.push({ type: 'delivery.status', digest: d, threadId: it.threadId, status: 'failed' })
          gave.push(d)
        }
        if (!gave.length) return { state: state as HolderState }
        const f = failed({ ...state, outbox }, gave, when)
        return { state: f.state, events: [...events, ...f.events] }
      },
    }
  }

  /** Why a non-terminal outbox item is given up at `when`, or null: its
   *  sender lifetime, where it ends no later than the horizon
   *  (failed(task-expired), Delivery 6110), else the horizon
   *  (failed(expired-by-adapter-policy)). A held item is never given up
   *  (Delivery RLTP-DEL-6140, 6110): only an acknowledgement or a validated
   *  terminal refusal ends it. */
  #giveUp (it: Readonly<OutboxItem>, when: Millis): 'task-expired' | 'expired-by-adapter-policy' | null {
    if (heldOf(it)) return null
    const first = it.history.length ? it.history[0].at : when
    const expiry = Math.min(first + this.#policy.horizonMs, Number.MAX_SAFE_INTEGER)
    const life = it.expiresAt
    if (life !== undefined && when >= life && life <= expiry) return 'task-expired'
    return when >= expiry ? 'expired-by-adapter-policy' : null
  }

  #itemOf (state: Readonly<HolderState>, digest: string): OutboxItem {
    if (!Object.hasOwn(state.outbox, digest)) throw new Error(`engine: journaled outbound ${digest} is missing from the outbox`)
    return state.outbox[digest]
  }

  #outboundOf (state: Readonly<HolderState>, digest: string): Outbound {
    const it = this.#itemOf(state, digest)
    // the one place a journaled document is handed out again: never an adopted one
    if (it.adopted === true) throw new Error(`engine: ${digest} is adopted and is never handed out`)
    return structuredClone({ digest, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt: it.attempt })
  }

  // ── built-ins ────────────────────────────────────────────────────────

  #tickDef (): InternalDef {
    const expired = (st: Readonly<HolderState>, w: Millis, room: ResumeRoom): HolderState => this.#expired(st, w, room)
    const budget = this.#tickBudget, capacity = this.#persistence.capacity, aside = this.#ticks
    return {
      human: false,
      // cut where one commit carries only so much (tick-room.ts); else this is one piece of any size
      apply (state, _p, round: Round, when) {
        const room = new ResumeRoom(round.budget ?? budget, capacity, state, when, aside)
        round.at = when
        round.room = room
        const next = expired(state, when, room), events = oversized(aside, room)
        return { state: next, ...(events.length ? { events } : {}) }   // unchanged: the engine still commits a raised lastWhen
      },
    }
  }

  /**
   * Whether a tick at `when` finds something to do on `state`: it lets something go, or sets a piece aside. Asked of
   * the tick itself, with room for one piece, so nothing says a second time what is over. What stands set aside is
   * nothing to do; so whoever is told to tick for a piece that turns out too large is told once. A hook that returns
   * another object that holds the same did nothing: what a commit would write is compared, not the objects.
   *
   * 'fails': it threw. The question is asked by an operation that has done its own work, committed or not, and only
   * names a time: it does not fail for it. It is the tick that says what is wrong, so the host is told to tick
   * (#tickAt), once a day.
   */
  #tickOwed (state: Readonly<HolderState>, when: Millis): boolean | 'fails' {
    try {
      const room = new ResumeRoom(ONE_PIECE, this.#persistence.capacity, state, when, this.#ticks)
      return differ(state, this.#expired(state, when, room)) || room.aside.length > 0
    } catch { return 'fails' }
  }

  /**
   * The time an operation names for `owed`: `soon` where a tick has something to do. Not again and again where that
   * fails: once the question failed, `soon` is said one time, for the tick to say what is wrong; and once a tick failed,
   * by which nothing changed, not at all. Until ASIDE_AGAIN after that the end of this day is named. A tick that
   * completes ends the day only where a tick began it: the question may fail where the tick does not, and the host
   * would come back for ever.
   */
  #tickAt (owed: boolean | 'fails', when: Millis, soon: Millis): Millis | undefined {
    if (owed === false) return undefined
    if (this.#failing !== undefined && when < this.#failing.until) return this.#failing.until
    this.#failing = owed === 'fails' ? { until: dueAt(when, ASIDE_AGAIN), tick: false } : undefined
    return soon
  }

  /** The state a tick makes of `state` within `room`; the same object where nothing is over. */
  #expired (state: Readonly<HolderState>, when: Millis, room: ResumeRoom): HolderState {
    const retention = this.#policy.retentionMs
    // effects leave with their acks (Delivery 4.2); prompts at expiry
    const effects = leaving(state.effects, ['effects'], 'effect', (x) => x.expiresAt <= when, room)
    const prompts = leaving(state.prompts, ['prompts'], 'prompt', (x) => x.expiresAt !== undefined && x.expiresAt <= when, room)
    // the act journal after the retention, each act with the documents no other one names: all of them are
    // terminal and past theirs by then (actEnd)
    /** by document, the acts kept that name it: a kept journal entry answers with it (replay needs the item) */
    const naming = new Map<string, number>()
    for (const a of Object.values(state.acts)) for (const d of a.outboundDigests) naming.set(d, (naming.get(d) ?? 0) + 1)
    const past = (it: Readonly<OutboxItem>): boolean => {
      const t = triasOf(it)
      return (t === 'delivered' || t === 'failed') && (it.history.length ? it.history[it.history.length - 1].at : 0) + retention <= when
    }
    const items = new Set<string>()
    const acts = leaving(state.acts, ['acts'], 'act', (x) => actEnd(state, x, retention) <= when, room, (x) => {
      const own = [...new Set(x.outboundDigests)].filter((d) => naming.get(d) === 1 && Object.hasOwn(state.outbox, d) && past(state.outbox[d]))
      return {
        rows: own.map((d): RowChange => [['outbox', d], state.outbox[d], undefined]),
        gone: () => { for (const d of x.outboundDigests) naming.set(d, naming.get(d)! - 1); for (const d of own) items.add(d) },
      }
    })
    // the other terminal documents, the retention after their last step
    const outbox = leaving(without(state.outbox, items), ['outbox'], 'item', (it, digest) => past(it) && !naming.get(digest), room)
    let next: HolderState = effects !== state.effects || prompts !== state.prompts || acts !== state.acts || outbox !== state.outbox ? { ...state, effects, prompts, acts, outbox } : state as HolderState
    // the modules' own retention, on what the engine's left
    for (const { name, retain } of this.#retain) {
      const held = next, after = room.through(expiry('retain', name), held, () => retain(held, when, room))
      if (after.effects !== next.effects) throw new Error('engine: a module\'s retain wrote the effect cache')
      next = after
    }
    // addresses (Delivery §5), on what the retention left, so a key whose
    // last claim left in this tick leaves with it: a key not shown for the
    // retention, and the own rkid of no live tuple, becomes a tombstone —
    // its id alone, kept forever; tombstones never shrink
    const held = next
    const live = new Set<string>()
    for (const r of Object.values(held.relationships)) for (const t of r.tuples) if (!t.deactivated) live.add(t.rkid)
    // and the rkids a module still needs (a deactivated prior whose continuity flow is open)
    // (at this tick's time: a claim that ends now ends in this tick)
    for (const k of this.#keepKeys) for (const rkid of k(held, when)) live.add(rkid)
    const over = Object.entries(held.addresses.keys).filter(([rkid, k]) => k.lastShown + retention <= when && !live.has(rkid)).map(([rkid]) => rkid)
    /** `cur` without the keys `rkids`, in one commit with their tombstones and with what the modules hold of them */
    const fallen = (cur: HolderState, rkids: readonly string[]): HolderState => {
      const tombstones = [...cur.addresses.tombstones]
      const fell: string[] = []
      for (const rkid of rkids) {
        // a member key (group/…) is an identity context, not a delivery
        // address of Delivery §5: it leaves without a tombstone, so the same
        // derivation can serve the same group again (a re-invitation)
        if (!cur.addresses.keys[rkid].label.startsWith('group/') && !tombstones.includes(rkid)) { tombstones.push(rkid); fell.push(rkid) }
      }
      let out: HolderState = { ...cur, addresses: { keys: without(cur.addresses.keys, new Set(rkids)), tombstones } }
      // what a module holds about a tuple whose key just became a tombstone leaves with it, in this commit
      if (fell.length) {
        const given = Object.freeze([...fell])
        // neither is the hook's to write. Both are frozen, so a write in place fails; the state handed to a
        // hook is frozen, so a member of it cannot be set; and what a hook returns is held against the two
        // the tick made, not against what the hook was handed
        const addresses = freezeDeep(out.addresses), effects = freezeDeep(out.effects)
        for (const r of this.#released) {
          const after = r(Object.freeze(out), given, when)
          if (after.addresses !== addresses || after.effects !== effects) throw new Error('engine: a module\'s released wrote the addresses or the effect cache')
          out = after
        }
      }
      return out
    }
    // where nothing bounds the commit the keys fall together, and the hooks run once
    if (!room.bounded) { if (over.length) next = fallen(next, over) } else {
      for (const rkid of over) {
        const piece = expiry('key', rkid, keyed(next, rkid))
        if (!room.begin(piece)) continue
        const after = fallen(next, [rkid])
        if (room.take(piece, room.changed(next, after))) next = after
      }
    }
    // last, what may wait
    for (const { name, discard } of this.#discard) {
      const held = next, after = room.through(expiry('discard', name), held, () => discard(held, when, room))
      if (after.addresses !== held.addresses || after.effects !== held.effects) throw new Error('engine: a module\'s discard wrote the addresses or the effect cache')
      next = after
    }
    return next
  }

  /** The duties a resume plans to run, in fixed order (dueAt, then id),
   *  and the registered kinds met at an unknown version. Each planned
   *  duty is checked again against the current state right before its
   *  handler runs (#resumeDef). */
  #dutyPlan (state: Readonly<HolderState>, when: Millis): { run: Array<{ duty: Duty, h: DutyHandler }>, unsupported: Duty[] } {
    const order = Object.values(state.duties).sort((a, b) => (dutyDue(a) - dutyDue(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const run: Array<{ duty: Duty, h: DutyHandler }> = []
    const unsupported: Duty[] = []
    for (const duty of order) {
      const h = this.#duties.get(duty.kind)
      if (!h) continue                                    // a kind no module here registers: kept, silent
      if (duty.v !== h.v) { unsupported.push(duty); continue }
      if (dutyRunnable(duty, h, state, when)) run.push({ duty, h })
    }
    return { run, unsupported }
  }

  #resumeDef (): InternalDef {
    const expiryAfter = (st: Readonly<HolderState>, w: Millis): Millis | undefined => this.#nextExpiry(this.#expiries(st), w)
    const policy = (): Policy => this.#policy
    const plan = (state: Readonly<HolderState>, when: Millis) => this.#dutyPlan(state, when)
    const handlers = (): ReadonlyMap<string, DutyHandler> => this.#duties
    const sweeps = (): ReadonlyMap<string, SweepHandler> => this.#sweeps
    const failed = (st: HolderState, digests: readonly string[], when: Millis) => this.#failed(st, digests, when)
    const ownRetries = (): ReadonlySet<string> => this.#ownRetries
    const giveUp = (it: Readonly<OutboxItem>, when: Millis) => this.#giveUp(it, when)
    const budget = this.#budget, capacity = this.#persistence.capacity, aside = this.#resumes
    return {
      human: false,
      // The whole transition is formed here, piece by piece: each duty and each sweep is prepared against the
      // snapshot and applied right after, because how much a piece changes is known only then, and that says
      // whether another one is begun (resume-room.ts). It is the transition of exactly this snapshot: a
      // preparation sees the snapshot alone, no handler's apply waits, and the commit is CAS on its version.
      async prepare (ctx, round: Round, version): Promise<InternalApplied> {
        const state = ctx.snapshot, when = ctx.when
        const p = policy()
        const room = new ResumeRoom(round.budget ?? budget, capacity, state, when, aside)
        round.at = when
        round.room = room
        const bound = (value: unknown): Prepared => Object.freeze({ value, version, commitSeq: state.commitSeq })
        let outbox: Record<string, OutboxItem> = { ...state.outbox }
        // the state so far: the snapshot itself until something changes, then over the one working copy of the outbox
        let cur = state as HolderState
        const emit: Outbound[] = []
        const events: EventDraft[] = []
        /** the events of the failure handlers, after the statuses of all the items given up */
        const afterwards: EventDraft[] = []
        let nextDueAt: Millis | undefined
        const due = (t: Millis): void => { nextDueAt = nextDueAt === undefined ? t : Math.min(nextDueAt, t) }
        // 1 — the outbox, by due time, then digest
        const order = Object.keys(state.outbox).sort((a, b) =>
          ((state.outbox[a].nextAttemptAt ?? 0) - (state.outbox[b].nextAttemptAt ?? 0)) || (a < b ? -1 : a > b ? 1 : 0))
        for (const digest of order) {
          const it = state.outbox[digest]
          const trias = triasOf(it)
          if (trias === 'delivered' || trias === 'failed') continue
          // the horizon applies to every non-terminal item except one accepted
          // with held: true (6140); for such an item neither the horizon nor a
          // sender lifetime ends it. For any other, a sender lifetime the type
          // declares ends it earlier, as failed(task-expired), never handed out
          // again (Delivery 6110, 6115)
          const why = giveUp(it, when)
          if (why) {
            const piece: WorkPiece = { work: 'document', ref: digest, ...toward(cur, [it.recipient.contactId]) }
            if (!room.begin(piece)) continue
            const { nextAttemptAt: _, ...rest } = it
            const over: OutboxItem = { ...rest, history: [...it.history, { status: 'failed', at: when, reason: why }] }
            outbox[digest] = over
            const before: HolderState = cur === state ? { ...state, outbox } : cur
            // with its failure handler, in one transaction and one piece
            const f = failed(before, [digest], when)
            if (!room.take(piece, [[['outbox', digest], it, over], ...room.changed(before, f.state)])) { outbox[digest] = it; continue }
            cur = f.state
            if (cur.outbox !== outbox) cur = { ...cur, outbox: (outbox = { ...cur.outbox }) }
            events.push({ type: 'delivery.status', digest, threadId: it.threadId, status: 'failed' })
            afterwards.push(...f.events)
            continue
          }
          const first = it.history.length ? it.history[0].at : when
          const expiry = Math.min(first + p.horizonMs, Number.MAX_SAFE_INTEGER)
          // a held item has no expiry (Delivery RLTP-DEL-6140)
          if (!heldOf(it)) due(it.expiresAt !== undefined ? Math.min(it.expiresAt, expiry) : expiry)
          // never re-emitted: an accepted item (the service has it) and one the
          // adapter holds (awaiting-transport, until it reports again)
          if (trias === 'accepted' || it.history[it.history.length - 1]?.status === 'awaiting-transport') continue
          // nor an adopted one, ever: another device handed it out (state.ts)
          if (it.adopted === true) continue
          // a type its module re-issues itself is never reproduced (Trust 6710)
          if (ownRetries().has(it.type)) continue
          if (it.nextAttemptAt !== undefined && it.nextAttemptAt > when) { due(it.nextAttemptAt); continue }
          const piece: WorkPiece = { work: 'document', ref: digest, ...toward(cur, [it.recipient.contactId]) }
          if (!room.begin(piece)) continue
          const attempt = it.attempt + 1
          const nextAttemptAt = dueAt(when, p.backoff(attempt))
          const again: OutboxItem = { ...it, attempt, nextAttemptAt, history: [...it.history, { status: 'submitted', at: when, attempt }] }
          if (!room.take(piece, [[['outbox', digest], it, again]])) continue
          outbox[digest] = again
          if (cur === state) cur = { ...state, outbox }
          emit.push(structuredClone({ digest, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt }))
          due(nextAttemptAt)
        }
        // 2 — duties, in the plan's order, each on the state the one before
        // left and checked against it right before its handler: still there
        // at the handler's version, due, its awaited head still holding. A
        // prepared duty whose data changed since its preparation is deferred
        // to the next resume, which prepares it afresh (due at once)
        const { run, unsupported } = plan(state, when)
        /** the place of the duty.unsupported events, told at the end */
        const unsupportedAt = events.length
        events.push(...afterwards)
        const drafts: OutboundDraft[] = []
        const renames: IdentityRename[] = []
        // the duties whose handler returned Applied (invariants.ts: fulfilment)
        const fulfilled: string[] = []
        // ran and stayed (not-due, refused): id → its record as it ran
        const kept = new Map<string, string>()
        // larger than one commit carries: tried again in its own time
        const laid = new Set<string>()
        /** the rows a transition from `before` to `after` changes, its documents among them */
        const rowsOf = (before: Readonly<HolderState>, after: Readonly<HolderState>, r: Applied): RowChange[] => [
          ...room.changed(before, after),
          ...(r.outbound ?? []).map((o): RowChange => [['outbox', o.digest], undefined, o]),
          // (the renames of a transition are followed in the stored acks at the commit, #run)
          ...(r.renames?.length ? room.changed(after, { ...after, effects: renameAcks(after.effects, r.renames) }) : []),
        ]
        for (const { duty, h } of run) {
          if (room.full) break                                              // the final pass names what is runnable still
          if (room.stands({ work: 'duty', ref: duty.id })) { laid.add(duty.id); continue }
          const value = h.prepare ? await h.prepare(ctx, duty, room) : undefined
          if (!Object.hasOwn(cur.duties, duty.id)) continue                 // fulfilled or dropped meanwhile
          const now = cur.duties[duty.id]
          // another kind or version since the plan: the next resume dispatches it
          if (now.kind !== duty.kind || now.id !== duty.id || now.v !== h.v || !dutyRunnable(now, h, cur, when)) continue   // the final pass sets its timer
          if (h.prepare && jcs(now) !== jcs(duty)) continue                 // prepared on other data
          const r = h.apply(cur, now, Object.freeze({ prepared: bound(value), backoff: p.backoff }), when)
          if (r === 'not-due' || isRefusal(r)) { kept.set(duty.id, jcs(now)); continue }
          // fulfilled: the duty leaves; what its handler opened is folded into
          // the state at once (an id already open is kept), so the duties
          // after it see it — their drop rules and their dedupe included
          const left = { ...r.state.duties }
          delete left[duty.id]
          for (const d of r.duties ?? []) if (!Object.hasOwn(left, d.id)) left[d.id] = d
          const next: HolderState = { ...r.state, duties: left }
          // toward the contact it names, or whom its documents go to
          const to = 'contactId' in duty && typeof duty.contactId === 'string' ? [duty.contactId] : (r.outbound ?? []).map((o) => o.recipient.contactId)
          if (!room.take({ work: 'duty', ref: duty.id, ...toward(cur, to) }, rowsOf(cur, next, r))) {
            // left for the next resume; else set aside (also where what the duty counted has filled the room)
            if (room.left) break
            laid.add(duty.id)
            continue
          }
          cur = next
          fulfilled.push(duty.id)
          drafts.push(...(r.outbound ?? []))
          events.push(...(r.events ?? []))
          renames.push(...(r.renames ?? []))
        }
        // 2b — the sweeps, on the state the duties left; a prepared piece
        // whose inputs moved is skipped and due again at once
        for (const [name, sw] of sweeps()) {
          const before = cur
          const r = sw.apply(cur, bound(await sw.prepare(ctx, room)), when, room)
          if (r.state.effects !== cur.effects) throw new Error(`engine: the sweep ${name} wrote the effect cache`)
          cur = r.state
          if (r.duties?.length) {
            const all = { ...cur.duties }
            for (const d of r.duties) if (!Object.hasOwn(all, d.id)) all[d.id] = d
            cur = { ...cur, duties: all }
          }
          room.count(rowsOf(before, cur, r))
          drafts.push(...(r.outbound ?? []))
          events.push(...(r.events ?? []))
          if (r.deferred) due(AT_ONCE)
        }
        // work a sweep owes now but did not prepare: a divergence the outbox
        // step (a give-up at the horizon) or a duty of this resume created —
        // due at once, prepared by the next resume
        if (cur !== state) {
          for (const sw of sweeps().values()) {
            const had = new Set(sw.pending(state, when))
            if (sw.pending(cur, when).some((k) => !had.has(k))) { due(AT_ONCE); break }
          }
        }
        // the timer from the final duty set, new duties included: a future
        // dueAt, or `when` for work runnable now that did not run (deferred,
        // newly created, newly unblocked); a duty that ran and stayed
        // (not-due, refused) sets none while its record is unchanged since
        // its run — changed by a later duty, it counts like any other
        for (const d of Object.values(cur.duties)) {
          const h = handlers().get(d.kind)
          if (!h || d.v !== h.v || kept.get(d.id) === jcs(d) || laid.has(d.id)) continue
          if (dutyDue(d) > when) due(dutyDue(d))
          // runnable and not done, among them every one behind the duty a full room ended the loop at: left, unless
          // it stands set aside
          else if (dutyRunnable(d, h, cur, when) && !room.stands({ work: 'duty', ref: d.id })) room.left = true
        }
        // (the new documents of the duties and the sweeps enter the outbox in #run, which counts their times)
        // 3 — acks still unsent (a restart between the receive commit and the
        // send, or no report yet): re-offered byte-identical on the retry
        // policy, by effect digest; at the horizon marked sent by it. The
        // cache is copied at the first assignment, and an assignment always
        // changes its entry (sent turns true; attempt grows, a positive safe
        // integer by the codec), so the copy is the change: held and future
        // acks alone leave the cache untouched, at no cost in its size
        const release: Outbound[] = []
        let effects: HolderState['effects'] | null = null
        for (const d of Object.keys(cur.effects).sort()) {
          const a = cur.effects[d].ack
          if (!a || a.sent) continue
          const expiry = ackNotAfterOf(a, p.horizonMs)
          const piece: WorkPiece = { work: 'ack', ref: d, ...toward(cur, [a.recipient.contactId]) }
          if (when >= expiry) {
            if (!room.begin(piece)) continue
            const { nextAttemptAt: _, held: _h, ...rest } = a
            const ended: HolderState['effects'][string] = { ...cur.effects[d], ack: { ...rest, sent: true, sentBy: 'horizon' } }
            if (room.take(piece, [[['effects', d], cur.effects[d], ended]])) (effects ??= { ...cur.effects })[d] = ended
            continue
          }
          due(expiry)
          // held: the adapter has it (awaiting-transport); pendingTransport offers it
          if (a.held !== undefined) continue
          if (a.nextAttemptAt !== undefined && a.nextAttemptAt > when) { due(a.nextAttemptAt); continue }
          if (!room.begin(piece)) continue
          const attempt = a.attempt + 1
          const nextAttemptAt = dueAt(when, p.backoff(attempt))
          const again: HolderState['effects'][string] = { ...cur.effects[d], ack: { ...a, attempt, nextAttemptAt } }
          if (!room.take(piece, [[['effects', d], cur.effects[d], again]])) continue
          ;(effects ??= { ...cur.effects })[d] = again
          release.push(ackOutbound(a, attempt, a.via))
          due(nextAttemptAt)
        }
        if (effects) cur = { ...cur, effects }
        // what was left for want of room is due at once, whoever left it; what stands set aside, in its own time
        // (against the state as the commit leaves it, the renames followed in the acks: #run)
        if (room.left || room.overtaken(renames.length ? { ...cur, effects: renameAcks(cur.effects, renames) } : cur)) due(AT_ONCE)
        if (room.again !== undefined) due(room.again)
        // a piece is announced when it is set aside, not while it stands so: here, or by the resume after the one whose commit was refused for it
        events.push(...oversized(aside, room))
        // announced once for all the resumes one amount of work takes: by the one that leaves nothing for want of
        // room
        if (!(room.full && nextDueAt === AT_ONCE)) events.splice(unsupportedAt, 0, ...unsupported.map((d): EventDraft => ({ type: 'duty.unsupported', dutyId: d.id, kind: d.kind, v: d.v })))
        // the expiry work tick does (the timer contract, the header)
        const ex = expiryAfter(cur, when)
        if (ex !== undefined) due(ex)
        return {
          state: cur, emit, events, outbound: drafts, release, detail: { fulfilled },
          ...(renames.length ? { renames } : {}),
          ...(nextDueAt !== undefined ? { nextDueAt } : {}),
        }
      },
      apply: (_state, prepared) => prepared.value as InternalApplied,
    }
  }

  /** an answer's hand-over began: it is no longer due (handOver) */
  #answeredDef (): InternalDef {
    return {
      human: false,
      apply (state, _p, input: { digest: string, n: number }) {
        const eff = ackEffects(state).get(input.digest)
        if (eff === undefined) return { state: state as HolderState }
        const a = state.effects[eff].ack!
        // the one answer under this number: its hand-over began, it is due no longer; the others stay
        if (a.due === undefined || !a.due.some((d) => d.n === input.n)) return { state: state as HolderState }
        const { due: _d, ...rest } = a
        const left = a.due.filter((d) => d.n !== input.n)
        return { state: { ...state, effects: { ...state.effects, [eff]: { ...state.effects[eff], ack: left.length ? { ...rest, due: left } : rest } } } }
      },
    }
  }

  /** the one rule for what a report changes, for `report` and `reportBatch` (#runReports) */
  #reportDef (): ReportDef {
    const failed = (st: HolderState, digests: readonly string[], when: Millis) => this.#failed(st, digests, when)
    return {
      apply (state, report, when) {
        if (!Object.hasOwn(state.outbox, report.digest)) {
          // an ack (outbox-less, no trias; Delivery RLTP-DEL-6330): sent once
          // a service took it or the adapter gave it up; awaiting-transport
          // records that the adapter holds it and ends nothing
          const eff = ackEffects(state).get(report.digest)
          if (eff === undefined) return { ok: false, code: 'unknown-digest' }
          const e = state.effects[eff]
          const a = e.ack!
          // a report about the hand-over of a duplicate's answer says nothing of the acknowledgement's own
          // retries, which may be on another line and may not have begun. It ends that one answer where it is
          // still due (handed out by `receive` and sent by the app itself; through a transport entry its
          // hand-over ended it already): taken by a service or failed, it is due no longer; held, it stays
          if (report.resend !== undefined) {
            const n = report.resend
            switch (report.status) {
              case 'awaiting-transport': return { state: state as HolderState }
              case 'accepted': case 'delivered': case 'failed': break
            }
            if (a.due === undefined || !a.due.some((d) => d.n === n)) return { state: state as HolderState }
            const { due: _d, ...kept } = a
            const left = a.due.filter((d) => d.n !== n)
            return { state: { ...state, effects: { ...state.effects, [eff]: { ...e, ack: left.length ? { ...kept, due: left } : kept } } } }
          }
          if (a.sent) return { state: state as HolderState }
          const { nextAttemptAt: _, held: _h, ...rest } = a
          let ack: StoredAck
          switch (report.status) {
            case 'awaiting-transport':
              if (a.held === report.reason) return { state: state as HolderState }
              ack = { ...rest, held: report.reason }
              break
            case 'accepted':
            case 'delivered':
              ack = { ...rest, sent: true, sentBy: 'accepted' }
              break
            case 'failed':
              ack = { ...rest, sent: true, sentBy: 'failed' }
              break
          }
          return { state: { ...state, effects: { ...state.effects, [eff]: { ...e, ack } } } }
        }
        const it = state.outbox[report.digest]
        // an adopted document was never handed to this holder's transport: a
        // report of it is of nothing this holder gave out
        if (it.adopted === true) return { ok: false, code: 'unknown-digest' }
        const trias = triasOf(it)
        const had = (s: OutboxStep['status']): boolean => it.history.some((x) => x.status === s)
        const same = { state: state as HolderState }
        let step: OutboxStep
        switch (report.status) {
          case 'awaiting-transport': {
            const last = it.history[it.history.length - 1]
            if (trias !== 'submitted') return same                                  // no step back before the trias
            if (last?.status === 'awaiting-transport' && last.reason === report.reason) return same
            step = { status: 'awaiting-transport', at: when, reason: report.reason }
            break
          }
          case 'accepted':
            if (report.held === true) {
              // a validated next step (Delivery RLTP-DEL-6140): from any
              // non-terminal state, once; a terminal item stays as it is
              if (trias === 'delivered' || trias === 'failed' || heldOf(it)) return same
              step = { status: 'accepted', at: when, held: true }
              break
            }
            if (had('accepted') || trias !== 'submitted') return same
            step = { status: 'accepted', at: when }
            break
          case 'delivered': {
            // lateness is the holder's own history: delivered after failed
            // (its own give-up or the adapter's) is late, whatever the flag says
            const m = markDelivered(state, report.digest, when)
            return m.event ? { state: { ...state, outbox: m.outbox }, events: [m.event] } : same
          }
          case 'failed':
            if (had('failed') || trias === 'delivered') return same
            step = report.reason === 'rejected-by-receiver'
              ? { status: 'failed', at: when, reason: report.reason, code: report.code }
              : { status: 'failed', at: when, reason: report.reason }
            break
        }
        const base = step.status === 'awaiting-transport' ? it : (({ nextAttemptAt: _, ...rest }) => rest)(it)
        // where the document waits is one step, the adapter's last word: another reason takes the place of the one
        // before, so that an adapter that goes to and fro, or reports made again, let no history grow
        const said = step.status === 'awaiting-transport' ? it.history.slice(0, it.history.findLastIndex((x) => x.status !== 'awaiting-transport') + 1) : it.history
        const outbox = { ...state.outbox, [report.digest]: { ...base, history: [...said, step] } }
        const events: EventDraft[] = step.status === 'awaiting-transport' ? [] : [{
          type: 'delivery.status', digest: report.digest, threadId: it.threadId, status: step.status,
          ...(step.status === 'accepted' && step.held === true ? { held: true as const } : {}),
        }]
        if (step.status === 'failed') {
          const f = failed({ ...state, outbox }, [report.digest], when)
          return { state: f.state, events: [...events, ...f.events] }
        }
        return { state: { ...state, outbox }, events }
      },
    }
  }

  #receiveDef (): InternalDef {
    const tasks = (): ReadonlyMap<string, TaskHandler> => this.#tasks
    const acks = (): ReadonlyMap<string, AckHandler> => this.#acks
    const acceptedHooks = (): ReadonlyArray<NonNullable<HolderModule['accepted']>> => this.#accepted
    const aliveHooks = (): ReadonlyArray<NonNullable<HolderModule['alive']>> => this.#alive
    const heeds = (): ReadonlyArray<(state: Readonly<HolderState>) => boolean> => this.#heeds
    const policy = (): Policy => this.#policy
    const elsewhere = (): ElsewhereAcks | null => this.#elsewhere
    return {
      human: false,
      prepare: (ctx, input: ReceiveInput) => prepareReceive(ctx, input.env, tasks(), elsewhere() ? (s, ref) => elsewhere()!.admits(s, ref) : null, (s) => heeds().some((f) => f(s))),
      apply (state, prepared, input: ReceiveInput, when) {
        const plan = prepared.value as ReceivePlan
        const via = input.via
        const cached = (ack: Effect['ack']): Effect => ({ ack, expiresAt: Math.min(when + policy().retentionMs, Number.MAX_SAFE_INTEGER) })
        switch (plan.kind) {
          case 'failed': {
            if (plan.alive === undefined) return { halt: true, detail: plan.result }
            // refused, and a sign of life: what the modules write of it commits beside the refusal
            let next = state as HolderState
            for (const hook of aliveHooks()) {
              next = hook(next, plan.alive, when)
              // a refusal takes nothing of the document: what a sign of life may write is the recognition
              // register, the duty that follows from it, and the mark on the arrival tuple, nothing else
              if (!sameBut(next, state, ['recognition', 'duties', 'relationships'])) throw new Error('engine: an alive hook wrote more than the register, the duties and the relationships')
            }
            return next === state ? { halt: true, detail: plan.result } : { state: next, detail: plan.result }
          }
          case 'duplicate': {
            // the stored ack, byte-identical; a terminal document has none
            // (its outbound attempt is one past the schedule's, which it does not move)
            // and an answer due (Delivery RLTP-DEL-6330): a hand-over of its
            // own, kept across a lock until it begins; while one is due, a
            // further duplicate is answered by it (the same bytes)
            // An answer is due per line: the duplicate's own (`via`), or the one for duplicates that named none.
            // One that is due for its line answers every further duplicate on that line; a duplicate on a line
            // that has none earns the next number. The acknowledgement's own retries, on the line of the
            // original, are apart from all of them.
            const a = state.effects[plan.digest].ack
            if (!a) return { state: state as HolderState, release: [], detail: { disposition: 'duplicate-known', digest: plan.digest } }
            const due = a.due ?? []
            const has = due.find((d) => sameLine(d.via, via))
            if (has === undefined) {
              // as many lines as the holder keeps an answer for at once: a duplicate on a further one is turned
              // away for now, with no acknowledgement handed out, so that whoever fetched it keeps it and brings
              // it again; taken as known it would be answered from nowhere the holder remembers
              if (due.length >= ANSWERS_DUE_MAX) return { halt: true, detail: { disposition: 'failed', reason: 'rate-limited', stage: 9, digest: plan.digest } }
              const n = (a.answers ?? 0) + 1
              const ack: StoredAck = { ...a, answers: n, due: [...due, { n, ...(via !== undefined ? { via } : {}) }] }
              return { state: { ...state, effects: { ...state.effects, [plan.digest]: { ...state.effects[plan.digest], ack } } }, release: [ackOutbound(a, a.attempt + 1, via, n)], detail: { disposition: 'duplicate-known', digest: plan.digest } }
            }
            return { state: state as HolderState, release: [ackOutbound(a, a.attempt + 1, via, has.n)], detail: { disposition: 'duplicate-known', digest: plan.digest } }
          }
          case 'ack': {
            if (plan.elsewhere !== undefined || !Object.hasOwn(state.outbox, plan.ref)) {
              // a document sent elsewhere (receive.ts): the module keeps the acknowledgement in
              // this commit, with the cache entry and the accepted hooks, or nothing completes
              const keeper = elsewhere()
              if (plan.elsewhere === undefined || keeper === null || Object.hasOwn(state.outbox, plan.ref)) throw new Error('engine: the acknowledgement was judged against a state that is not this one')
              const kept = keeper.keep(state, {
                ref: plan.ref, threadId: plan.arrival.threadId, rkid: plan.arrival.rkid, issuer: plan.doc.issuer, keyAgreement: plan.elsewhere.keyAgreement,
              }, when)
              // it cannot be kept: no effect, no cache entry; the carrier keeps it (as a document beyond a bound, RLTP-DEL-5820)
              if (kept === 'full') return { halt: true, detail: { disposition: 'failed', reason: 'rate-limited', stage: 9, digest: plan.digest } }
              let next = kept.state
              if (next.effects !== state.effects || next.outbox !== state.outbox) throw new Error('engine: keeping an acknowledgement wrote the effect cache or the outbox')
              const took = kept.state !== state
              for (const hook of acceptedHooks()) {
                next = hook(next, plan.doc, plan.arrival, took)
                if (next.effects !== state.effects) throw new Error('engine: an accepted hook wrote the effect cache')
              }
              return { state: { ...next, effects: { ...next.effects, [plan.digest]: cached(null) } }, detail: { disposition: 'unique', digest: plan.digest, type: ACK_TYPE, ref: plan.ref } }
            }
            // terminal: the sender-status update and its cache entry, no ack;
            // the issuing module's ack handler runs in the same transaction
            const m = markDelivered(state, plan.ref, when)
            let next: HolderState = { ...state, outbox: m.outbox }
            const events: EventDraft[] = m.event ? [m.event] : []
            const h = acks().get(state.outbox[plan.ref].type)
            if (h) {
              const r = h(next, plan.ref, when)
              if (r.state.effects !== next.effects) throw new Error(`engine: the ack handler of ${state.outbox[plan.ref].type} wrote the effect cache`)
              next = r.state
              events.push(...(r.events ?? []))
            }
            // a verified ack is an accepted document of its issuer too: the
            // modules' accepted hooks, in the same transaction
            const took = m.event !== null || next.outbox !== m.outbox || !sameBut(next, state, ['outbox'])
            for (const hook of acceptedHooks()) {
              next = hook(next, plan.doc, plan.arrival, took)
              if (next.effects !== state.effects) throw new Error('engine: an accepted hook wrote the effect cache')
            }
            return {
              state: { ...next, effects: { ...next.effects, [plan.digest]: cached(null) } },
              events,
              detail: { disposition: 'unique', digest: plan.digest, type: ACK_TYPE, ref: plan.ref },
            }
          }
          case 'task': {
            const h = tasks().get(plan.type)!
            const r = h.apply(state, handlerPrepared(prepared, plan.value), plan.doc, plan.arrival)
            if (isTaskRefusal(r)) {
              const failedDetail = { disposition: 'failed', reason: r.reason, stage: 9, digest: plan.digest, ...(r.ref !== undefined ? { ref: r.ref } : {}) }
              if (!r.latch) return { halt: true, detail: failedDetail }
              // the Encounter latch exception (receive.ts): only the latch commits
              checkLatch(state, r.latch, when)
              return { state: r.latch, detail: failedDetail }
            }
            if (isTaskDiscarded(r)) {
              // a resource-limit discard: its state commits; no cache entry, no ack
              if (r.state.effects !== state.effects) throw new Error(`engine: the handler of ${plan.type} wrote the effect cache`)
              return { state: r.state, detail: { disposition: 'discarded', digest: plan.digest, type: plan.type, reason: r.reason, ...(r.ref !== undefined ? { ref: r.ref } : {}) } }
            }
            if (r.state.effects !== state.effects) throw new Error(`engine: the handler of ${plan.type} wrote the effect cache; the core writes it`)
            // the modules' accepted hooks, in the same transaction
            let after = r.state
            const took = r.state !== state
            for (const hook of acceptedHooks()) {
              after = hook(after, plan.doc, plan.arrival, took)
              if (after.effects !== state.effects) throw new Error('engine: an accepted hook wrote the effect cache')
            }
            return {
              state: { ...after, effects: { ...state.effects, [plan.digest]: cached({ ...plan.ack, at: when, attempt: 1, nextAttemptAt: dueAt(when, policy().backoff(1)), sent: false, ...(via !== undefined ? { via } : {}) }) } },
              ...(r.outbound ? { outbound: r.outbound } : {}),
              ...(r.events ? { events: r.events } : {}),
              ...(r.duties ? { duties: r.duties } : {}),
              ...(r.renames ? { renames: r.renames } : {}),
              release: [ackOutbound(plan.ack, 1, via)],
              acked: plan.digest,
              detail: { disposition: 'unique', digest: plan.digest, type: plan.type, rkid: plan.arrival.rkid },
            }
          }
        }
      },
    }
  }

  // ── public surface ───────────────────────────────────────────────────

  act (command: string, input: unknown, when: Millis, opts: { actId?: string } = {}): Promise<ActResult> {
    let def: InternalDef | undefined
    let bound: unknown
    let hash: Promise<string> | undefined
    let actId: string | undefined
    try {
      def = this.#commands.get(command)
      if (!def) throw new Error((BUILTIN as readonly string[]).includes(command) ? `${command} is built in: call engine.${command}()` : `unknown command ${command}`)
      checkWhen(when)
      // read once: what is checked here is what the journal is asked for
      const given: unknown = opts.actId
      if (typeof given === 'string' && given.startsWith(GATED_PREFIX)) return Promise.resolve({ ok: false, code: 'actid-reserved' })
      actId = def.human ? given as string | undefined : undefined
      if (def.human && (typeof actId !== 'string' || actId === '')) return Promise.resolve({ ok: false, code: 'actid-missing' })
      // bound here, synchronously: later changes by the caller reach nothing
      bound = bindInput(input)
      if (def.human) {
        hash = digestOf(this.#crypto.subtle, { command, input: bound })
        hash.catch(() => undefined)   // awaited in the queue; no unhandled rejection meanwhile
      }
    } catch (e) { return Promise.reject(e) }
    const d = def
    return this.#enqueue(async () => {
      return actResult(await this.#run(d, { kind: 'act', command }, bound, when, actId, hash === undefined ? undefined : await hash))
    })
  }

  gated (name: string, input: unknown, carry: unknown, key: string): Promise<GatedResult> {
    const gate = this.#gate
    let def: GatedDef
    let bound: unknown
    let hash: Promise<string>
    let called: Millis
    try {
      if (!gate) throw new Error('this engine has no gate')
      if (typeof name !== 'string' || !Object.hasOwn(gate.defs, name)) throw new Error(`unknown gated act ${String(name)}`)
      def = gate.defs[name]
      if (typeof key !== 'string' || key === '') return Promise.resolve({ ok: false, code: 'actid-missing' })
      // a closed engine answers `closed` and asks nothing of its ports: the clock may be shut down with the app
      if (this.#closed) return Promise.reject(closedError())
      called = this.#now()
      // bound here, synchronously: later changes by the caller reach nothing
      bound = bindInput(input)
      // marked as a gated act's, so that the journal tells it from an act of the app
      hash = digestOf(this.#crypto.subtle, { command: name, input: bound }).then((h) => GATED_PREFIX + h)
      hash.catch(() => undefined)   // awaited in the queue; no unhandled rejection meanwhile
    } catch (e) { return Promise.reject(e) }
    const actId = GATED_PREFIX + key
    // the clock as last read, beside the holder's time (which never runs back): a window has two ends, and a
    // clock set back must not open the lower one
    let clock = called
    // the latest time this call has decided at, over all its attempts: a conflict starts a new attempt of the
    // same call, which reads and prepares anew but never decides at an earlier time than one before it did
    let decided = called
    // what the attempt that is running would start once its commit has landed; set anew by every apply
    const nothing = (): GatedSent => ({ state: 'not-sent', why: 'nothing-to-send' })
    let start: () => unknown = nothing
    const internal: InternalDef = {
      human: true,
      ...(def.prepare ? { prepare: (ctx: PrepareCtx, i: unknown) => def.prepare!(ctx, i, carry) } : {}),
      apply: (state, prepared, i, at) => {
        start = nothing
        decided = at
        const r = def.apply(state, prepared, i, carry, at)
        // `apply` is the def's function: the engine is asked whether it is open before its answer is looked at,
        // so a closed engine answers `closed` whatever the def returned
        open()
        if (isRefusal(r)) {
          // the type has no latch; a def written in JavaScript may still hand one over
          if ((r as Refusal).latch) throw new Error(`engine: the gated act ${name} refused with a latch`)
          return r
        }
        // the transition goes on to the commit path as the def returned it, not as a copy: a copy would lose what
        // it carries on its prototype. Of the gate's own it is read for `post` alone, once
        const post: unknown = r.post
        // a condition of time of the act itself, read once and bound to the transition it came on: asked like a
        // post's, at the holder's time and at the clock as read after the preparation
        const own: unknown = r.holds
        if (own !== undefined) {
          if (typeof own !== 'function') throw new Error(`engine: the gated act ${name} names a holds that is no function`)
          const mine = own.bind(r) as (ms: Millis) => boolean
          const inside = mine(at) === true && mine(clock) === true
          open()
          if (!inside) return { ok: false, code: 'outside-window' }
        }
        if (post === undefined) return r
        if (post === null || typeof post !== 'object') throw new Error(`engine: the gated act ${name} names a post that is no object`)
        // each part is read once, here: what is checked is what is sent
        const p = post as Record<string, unknown>
        const url: unknown = p.url, body: unknown = p.body, maxBytes: unknown = p.maxBytes, holds: unknown = p.holds
        if (typeof url !== 'string' || typeof body !== 'string' || !Number.isSafeInteger(maxBytes) || (maxBytes as number) < 0 || typeof holds !== 'function') {
          throw new Error(`engine: the gated act ${name} names a post without url, body, maxBytes and holds`)
        }
        // bound to the post it came on, as the def wrote it
        const window = holds.bind(post) as GatedPost['holds']
        // the window at the time of the decision, at the holder's time and at the clock as read after the
        // preparation, both: an answer whose request is outside it commits nothing
        // the window is the post's function: once it has answered, the engine is asked again, before the answer
        // counts
        const inside = window(at) === true && window(clock) === true
        open()
        if (!inside) return { ok: false, code: 'outside-window' }
        start = () => this.#startPost(gate, { url, body, maxBytes: maxBytes as number, holds: window })
        return r
      },
    }
    // closed while the act was running: it ends `closed` before its decision and commits nothing (it could not
    // send any more). A closed engine does not ask the clock; and the clock is a function of the app, so the
    // engine is asked again once it has answered: whatever it did, close() included, is done by then
    const open = (): void => { if (this.#closed) throw closedError() }
    const run: GateRun = { open, send: { fresh: () => { open(); clock = this.#now(); open(); return Math.max(clock, decided) }, committed: () => start() } }
    return this.#enqueue(async () => {
      // an object around the result: the answer to the POST is awaited outside the queue
      return { r: await this.#run(internal, { kind: 'act', command: name }, bound, called, actId, await hash, run) }
    }).then(async ({ r }): Promise<GatedResult> => {
      if (isHalt(r)) throw new Error('engine: a gated act does not halt')
      if (!r.ok) return r
      const base = { ok: true as const, replayed: r.replayed === true, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) }
      if (r.replayed === true) return { ...base, sent: { state: 'unknown' } }
      const begun = r.after as Exclude<GatedSent, { state: 'started' }> | { state: 'begun', reply: Promise<Fetched | { error: string }> }
      if (begun.state !== 'begun') return { ...base, sent: begun }
      let reply: Fetched | { error: string }
      try { reply = await begun.reply } catch { reply = { error: 'unreachable' } }
      return { ...base, sent: { state: 'started', reply } }
    })
  }

  /** The gate's clock: a time in non-negative integer milliseconds, or a throw (the caller's port). */
  #now (): Millis {
    const t = this.#gate!.now()
    checkWhen(t)
    return t
  }

  /**
   * The start of a gated act's POST. Called by #run in the branch of the
   * successful commit and from nowhere else; synchronous to its end. In
   * order, with nothing awaited between: that the engine is open (a closed
   * one asks nothing of its ports); the clock, read now; the window at
   * that time; then, last, that the engine is open; then the transport's
   * `post`. The window is judged on the clock as read, not raised to the
   * holder's time: the decision already held at the holder's time, which
   * this commit wrote, so only the clock can have left the window since,
   * at either end. The open check comes last because the clock and the
   * window are functions: whatever they do, close() included, is done
   * before it.
   */
  #startPost (gate: Gate, post: GatedPost): Exclude<GatedSent, { state: 'started' }> | { state: 'begun', reply: Promise<Fetched | { error: string }> } {
    // closed during the commit: said so, and the clock is not asked
    if (this.#closed) return { state: 'not-sent', why: 'closed' }
    let now: Millis
    try { now = this.#now() } catch { return { state: 'not-sent', why: 'clock' } }
    let holds = false
    try { holds = post.holds(now) === true } catch { holds = false }
    if (!holds) return { state: 'not-sent', why: this.#closed ? 'closed' : 'window' }
    if (this.#closed) return { state: 'not-sent', why: 'closed' }
    try {
      return { state: 'begun', reply: Promise.resolve(gate.transport.post(post.url, post.body, { maxBytes: post.maxBytes })) }
    } catch {
      return { state: 'unknown' }
    }
  }

  tick (when: Millis): Promise<ActResult> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    return this.#enqueue(async () => {
      const { r, room, at } = await this.#within(this.#builtins.tick, { kind: 'tick' }, this.#ticks, when)
      if (this.#failing?.tick) this.#failing = undefined
      // what was left for want of room is over already, and so is what this tick made possible: a piece it set aside
      // whose row a later one changed. Due at once, and here the call ends, so in the caller's time (as in resume).
      // What else stands set aside is due in its own. Where the question fails no tick is called for at once, this one
      // has just run whole; but what it left is owed all the same
      const owed = this.#tickOwed(r.state!, at)
      if (owed === 'fails') this.#tickAt(owed, at, when)
      const due = owed === true || (owed === 'fails' && room.left) ? when
        : Math.min(room.again ?? Infinity, r.nextDueAt ?? Infinity, owed === 'fails' ? this.#failing!.until : Infinity)
      return actResult(due === Infinity ? r : { ...r, nextDueAt: due })
    })
  }

  resume (when: Millis): Promise<ResumeResult> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    // fail closed: a resume that throws anywhere — the settling of an
    // earlier commit included — leaves nothing to go out until one completes
    return this.#enqueue(async () => {
      this.#resumed = false
      // what the modules settle first (HolderModule.opening), each in its own commit
      const before: HolderEvent[] = []
      let due: Millis | undefined
      for (const [name, def] of this.#openings) {
        const again = this.#mayWait.get(name)
        let o: RunResult
        try { o = await this.#run(def, { kind: 'act', command: name }, undefined, when) } catch (e) {
          if (!(e instanceof OverCapacity) || again === undefined) throw e
          due = Math.min(due ?? Infinity, dueAt(when, again))
          continue
        }
        if (isHalt(o) || !o.ok) throw new Error(`engine: the opening step ${name} does not refuse`)
        before.push(...o.events)
        if (o.nextDueAt !== undefined) due = due === undefined ? o.nextDueAt : Math.min(due, o.nextDueAt)
      }
      const { r, at } = await this.#within(this.#builtins.resume, { kind: 'resume' }, this.#resumes, when)
      this.#resumed = true
      let nextDueAt = r.nextDueAt === undefined ? due : due === undefined ? r.nextDueAt : Math.min(r.nextDueAt, due)
      // "at once" is said in the caller's time: with a clock behind the last commit's, the engine's own time lies
      // ahead of it, and the caller would wait for it
      if (nextDueAt === AT_ONCE) nextDueAt = when
      // something is over that no tick let go: its time passed while the holder was closed or its host did not tick, or
      // a piece set aside may go now. A time for the app's timer, which calls tick and then resume; not this time, at
      // which it calls resume alone until that names a later one
      const tick = this.#tickAt(this.#tickOwed(r.state!, at), at, dueAt(when, TICK_AFTER))
      if (tick !== undefined) nextDueAt = Math.min(nextDueAt ?? Infinity, tick)
      return { outbound: r.outbound, events: before.length ? freezeDeep([...before, ...r.events]) : r.events, ...(nextDueAt !== undefined ? { nextDueAt } : {}) }
    }).catch((e) => { this.#resumed = false; throw e })
  }

  /**
   * The one commit of a resume or a tick. The room only estimates: where the store refuses the commit as larger than
   * it carries, nothing of it stands, and the round is formed again with a sixteenth of what the refused one held, and
   * so on down to one piece. A piece refused alone is set aside, and the round goes on without it; each turn takes less
   * or sets another one aside, so the turns end. The next round starts with the whole budget again: most often one
   * piece was the reason, and where the store carries less than it says each round finds its size in a few turns.
   */
  async #within (def: InternalDef, op: CommitOp, aside: Aside, when: Millis): Promise<{ r: Extract<RunResult, { ok: true }>, at: Millis, room: ResumeRoom }> {
    const refusedNow = new Set<string>()
    // a tick that failed, and not for a store that did not answer, which the next try may find well (#tickAt)
    const stopped = (e: unknown, at: Millis): unknown => {
      if (op.kind === 'tick' && (!(e instanceof InfraError) || e instanceof OverCapacity)) this.#failing = { until: dueAt(at, ASIDE_AGAIN), tick: true }
      return e
    }
    let budget: ResumeBudget | undefined
    for (;;) {
      const round: Round = { ...(budget ? { budget } : {}), at: when }
      let r: RunResult
      try { r = await this.#run(def, op, round, when) } catch (e) {
        if (!(e instanceof OverCapacity) || round.room === undefined) throw stopped(e, round.at)
        const { taken, bytes, rows } = round.room
        if (taken.size > 1 && budget !== ONE_PIECE) {
          // (of the last budget where that was less: a large piece can fill more than any budget)
          const less = { bytes: Math.min(bytes, budget?.bytes ?? Infinity) / 16, rows: Math.min(rows, budget?.rows ?? Infinity) / 16 }
          budget = less.bytes > 1 && less.rows > 1 ? less : ONE_PIECE
          continue
        }
        // (two only where a hook asked for one and changed more without asking: that is the last)
        const refused = [...taken].at(-1)
        // no piece in it, or one that was set aside and formed all the same: nothing smaller can be tried
        if (refused === undefined || refusedNow.has(refused[0])) throw stopped(e, round.at)
        refusedNow.add(refused[0])
        aside.set(refused[0], { ...refused[1], told: aside.get(refused[0])?.told ?? false })
        continue
      }
      if (isHalt(r) || !r.ok) throw new Error(`engine: ${op.kind} does not refuse`)
      const room = round.room!
      for (const k of room.taken.keys()) aside.delete(k)
      // one whose time came and that no round asked for any more is owed no longer
      if (!room.left) for (const [k, a] of aside) if (round.at >= a.again && !room.asked.has(k)) aside.delete(k)
      for (const a of aside.values()) a.told = true
      for (const a of room.aside) aside.set(pieceKey(a.piece), { ...a, told: true })
      return { r, at: round.at, room }
    }
  }

  report (report: DeliveryReport, when: Millis): Promise<ActResult> {
    let bound: DeliveryReport
    try { checkWhen(when); bound = reportInput(report) } catch (e) { return Promise.reject(e) }
    return this.#enqueue(async () => (await this.#runReports([bound], when))[0])
  }

  reportBatch (reports: readonly DeliveryReport[], when: Millis): Promise<ReportBatchResult> {
    let bound: DeliveryReport[]
    try {
      checkWhen(when)
      if (!Array.isArray(reports)) throw new TypeError('reportBatch takes an array of reports')
      bound = Array.from({ length: Math.min(reports.length, REPORT_BATCH_MAX) }, (_, i) => reportInput(reports[i]))
    } catch (e) { return Promise.reject(e) }
    return this.#enqueue(async () => {
      const results = await this.#runReports(bound, when)
      return { taken: results.length, results }
    })
  }

  receive (env: unknown, when: Millis, opts?: { via?: Via }): Promise<ReceiveResult> {
    // (the line is read here, once, into a value of its own: what the caller does to its object later reaches nothing)
    let via: Via | undefined
    try { checkWhen(when); via = viaOf(opts) } catch (e) { return Promise.reject(e) }
    // bound at the call like any input; what is not JSON is no envelope
    let env0: unknown
    try { env0 = bindInput(env) } catch { env0 = null }
    const bound: ReceiveInput = Object.freeze({ env: env0, via })
    return this.#enqueue(async () => {
      const r = await this.#run(this.#builtins.receive, { kind: 'receive' }, bound, when)
      if (isHalt(r)) return r.detail as ReceiveResult
      if (!r.ok) throw new Error('engine: receive does not refuse')
      // a latch committed, or a sign of life beside a refusal: the refusal, and the time to come back where the commit set one
      if ((r.detail as { disposition?: string } | undefined)?.disposition === 'failed') return { ...(r.detail as object), ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) } as ReceiveResult
      const d = r.detail as { disposition: 'unique' | 'duplicate-known' | 'discarded', digest: string, type?: string, reason?: 'resource-limit' | 'rejected', ref?: string }
      if (d.disposition === 'discarded') return { disposition: 'discarded', digest: d.digest, type: d.type!, reason: d.reason!, ...(d.ref !== undefined ? { ref: d.ref } : {}), ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) }
      return d.disposition === 'unique'
        ? { disposition: 'unique', digest: d.digest, type: d.type!, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) }
        : { disposition: 'duplicate-known', digest: d.digest, outbound: r.outbound }
    })
  }

  subscribe (listener: CommitListener): () => void {
    if (typeof listener !== 'function') throw new TypeError('listener must be a function')
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  snapshot (): Promise<EngineSnapshot> {
    return this.#enqueue(async () => {
      const { state } = await this.#read()
      return Object.freeze({ state, commitSeq: state.commitSeq })
    })
  }

  replay (actId: string, when: Millis): Promise<ReplayResult> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    if (typeof actId !== 'string' || actId === '') return Promise.resolve(Object.freeze({ ok: false as const, code: 'actid-missing' as const }))
    return this.#enqueue(async () => {
      const { state } = await this.#read()
      if (!Object.hasOwn(state.acts, actId)) return Object.freeze({ ok: false as const, code: 'unknown-act' as const })
      const rec = state.acts[actId]
      // as a repeat of the act would see them at max(when, lastWhen), without
      // the give-up it would commit first: a pure read
      const at = Math.max(when, state.lastWhen)
      const outbound = rec.outboundDigests.map((digest) => {
        const it = Object.hasOwn(state.outbox, digest) ? state.outbox[digest] : undefined
        const t = it ? triasOf(it) : undefined
        return { digest, live: it !== undefined && t !== 'delivered' && t !== 'failed' && this.#giveUp(it, at) === null }
      })
      return freezeDeep({ ok: true as const, result: { actId: rec.actId, commitSeq: rec.commitSeq, at: rec.at, events: structuredClone(rec.events) as HolderEvent[], outbound } })
    })
  }

  pendingTransport (when: Millis): Promise<TransportView | TransportRefusal> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    return this.#enqueue(async () => {
      if (!this.#resumed) return Object.freeze({ ok: false as const, code: 'not-resumed' as const })
      const { state } = await this.#read()
      // the holder's time never runs back: an earlier `when` reads at lastWhen
      const at = Math.max(when, state.lastWhen)
      const entries = transportEntries(state, at, this.#policy.horizonMs).filter((e) => !this.#withheld(state, e)).map((e) => {
        const f = freezeDeep(e)
        this.#issued.add(f)
        return f
      })
      const answerable = answerableEntries(state, at, (it) => this.#giveUp(it, at) === null).map((e) => freezeDeep(e))
      return Object.freeze({ ok: true as const, commitSeq: state.commitSeq, at, entries: Object.freeze(entries), answerable: Object.freeze(answerable) })
    })
  }

  mayHandOver (entry: TransportEntry, when: Millis): Promise<boolean> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    if (this.#closed || entry === null || typeof entry !== 'object' || !this.#issued.has(entry)) return Promise.resolve(false)
    return this.#enqueue(() => this.#mayGo(entry, when)).catch((e) => {
      if (e instanceof InfraError && e.code === 'closed') return false
      throw e
    })
  }

  handOver (entry: TransportEntry, when: Millis, start: () => boolean): Promise<boolean> {
    try { checkWhen(when) } catch (e) { return Promise.reject(e) }
    if (typeof start !== 'function') return Promise.reject(new TypeError('handOver needs a start function'))
    if (this.#closed || entry === null || typeof entry !== 'object' || !this.#issued.has(entry)) return Promise.resolve(false)
    return this.#enqueue(async () => {
      if (!this.#resumed) return false
      const { state } = await this.#read()
      // no await from here to start(): close() and every other operation
      // of this engine come before the check or after the start
      if (!this.#passes(state, entry, when)) return false
      if (start() !== true) return false
      // an answer's hand-over has begun: it is no longer due (a later
      // duplicate grants the next); a commit that fails leaves it due, and
      // it may go out once more — the receiver absorbs it
      if (entry.resend !== undefined) {
        try { await this.#run(this.#answeredDef(), { kind: 'report', status: 'answered' }, { digest: entry.digest, n: entry.resend }, Math.max(when, state.lastWhen)) } catch { /* stays due */ }
      }
      return true
    }).catch((e) => {
      if (e instanceof InfraError && e.code === 'closed') return false
      throw e
    })
  }

  /** the gate's check, inside the queue: open, resumed, still pending in
   *  the store as issued, before its deadline */
  async #mayGo (entry: TransportEntry, when: Millis): Promise<boolean> {
    if (!this.#resumed) return false
    const { state } = await this.#read()
    return this.#passes(state, entry, when)
  }

  /** synchronous: open, resumed, the entry pending in `state` as issued,
   *  before its deadline at max(when, lastWhen) */
  #passes (state: Readonly<HolderState>, entry: TransportEntry, when: Millis): boolean {
    if (this.#closed || !this.#resumed || this.#withheld(state, entry)) return false
    const now = transportEntryOf(state, entry.kind, entry.digest, Math.max(when, state.lastWhen), this.#policy.horizonMs, entry.resend)
    return now !== null && now.resend === entry.resend && jcs(now.envelope) === jcs(entry.envelope)
  }

  /** a module withholds the outbox document of this entry on this state (HolderModule.withholds) */
  #withheld (state: Readonly<HolderState>, entry: { kind: string, digest: string }): boolean {
    if (entry.kind !== 'document' || !Object.hasOwn(state.outbox, entry.digest)) return false
    const it = state.outbox[entry.digest]
    return this.#withholds.some((f) => f(state, it))
  }

  close (): Promise<void> {
    this.#closed = true
    return this.#chain.then(() => undefined, () => undefined)
  }

  get closed (): boolean { return this.#closed }

  get crypto (): CryptoHandle { return this.#crypto }
}

/** When the journal entry of an act may leave (tick): the retention after
 *  its commit and after the last step of each of its documents that is
 *  terminal — the act's result stays as long as the completion of its
 *  documents does; Infinity while one of them is not terminal yet (its
 *  give-up makes it terminal, and the deadline follows then). */
const actEnd = (state: Readonly<HolderState>, a: Readonly<ActRecord>, retention: number): Millis => {
  let end = a.at
  for (const d of a.outboundDigests) {
    if (!Object.hasOwn(state.outbox, d)) continue
    const it = state.outbox[d]
    const t = triasOf(it)
    if (t !== 'delivered' && t !== 'failed') return Infinity
    if (it.history.length) end = Math.max(end, it.history[it.history.length - 1].at)
  }
  return end + retention
}

/** The send deadline of an outbox item: the horizon from its first
 *  submission, or the sender lifetime its type declared if that is
 *  earlier (#giveUp's two bounds as one instant). */
const notAfterOf = (it: Readonly<OutboxItem>, horizonMs: number): Millis | null => {
  // a held item ends at no instant (Delivery RLTP-DEL-6140)
  if (!it.history.length || heldOf(it)) return null
  const expiry = Math.min(it.history[0].at + horizonMs, Number.MAX_SAFE_INTEGER)
  return it.expiresAt !== undefined ? Math.min(it.expiresAt, expiry) : expiry
}

/** The same of an acknowledgement: the horizon from the commit that took the document. */
const ackNotAfterOf = (a: Readonly<StoredAck>, horizonMs: number): Millis => Math.min(a.at + horizonMs, Number.MAX_SAFE_INTEGER)

/** ackEffects of a committed state, kept while the state is: a frozen state never changes (the engine's
 *  snapshots are deep-frozen), and a commit makes a new one, so nothing is kept across commits. */
const ackEffectsKept = new WeakMap<object, ReadonlyMap<string, string>>()

/** The effect that answers for each ack digest: the first effect, in the
 *  enumeration order of `state.effects`, whose ack has it (the engine makes
 *  no two acks of one digest: an ack names the document it acknowledges,
 *  and the effect is kept under that document's digest). The one rule for
 *  the transport set, the gate, a report of an ack and the answered step.
 *  One pass, once per frozen state: the reads on one committed state (a
 *  pendingTransport and the gate for each of its entries) share it. */
function ackEffects (state: Readonly<HolderState>): ReadonlyMap<string, string> {
  // the state's own freeze only: Object.isFrozen of a map of thousands of entries reads every one
  const frozen = Object.isFrozen(state)
  const kept = frozen ? ackEffectsKept.get(state) : undefined
  if (kept) return kept
  const of = new Map<string, string>()
  for (const d of Object.keys(state.effects)) {
    const a = state.effects[d].ack
    if (a !== null && !of.has(a.digest)) of.set(a.digest, d)
  }
  if (frozen) ackEffectsKept.set(state, of)
  return of
}

/** The transport entry of one pending document or ack at `when`, or null:
 *  terminal, accepted, sent, past its deadline, or absent (RLTP-DEL-6135:
 *  absent means stop). `acks`: ackEffects of `state`, when the caller
 *  looks up many. */
function transportEntryOf (state: Readonly<HolderState>, kind: 'document' | 'ack', digest: string, when: Millis, horizonMs: number, resend?: number, acks?: ReadonlyMap<string, string>): TransportEntry | null {
  if (kind === 'document') {
    if (!Object.hasOwn(state.outbox, digest)) return null
    const it = state.outbox[digest]
    // an adopted document is nothing this holder keeps for transport
    if (it.adopted === true) return null
    const trias = triasOf(it)
    if (trias !== 'submitted') return null
    const notAfter = notAfterOf(it, horizonMs)
    if (notAfter === null || when >= notAfter) return null
    const last = it.history[it.history.length - 1]
    return structuredClone({
      digest, kind, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt: it.attempt, since: it.history[0].at, notAfter,
      ...(last.status === 'awaiting-transport' ? { held: last.reason } : it.nextAttemptAt !== undefined ? { nextAttemptAt: it.nextAttemptAt } : {}),
    })
  }
  const d = (acks ?? ackEffects(state)).get(digest)
  if (d === undefined) return null
  const a = state.effects[d].ack!
  if (resend !== undefined) {
    // a duplicate's answer: its own hand-over, apart from the retries and
    // whatever state they are in, while due and the effect keeps the ack (6335)
    const owed = a.due?.find((x) => x.n === resend)
    if (owed === undefined || when >= state.effects[d].expiresAt) return null
    return structuredClone({
      digest, kind, envelope: a.envelope, type: ACK_TYPE, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at,
      notAfter: state.effects[d].expiresAt, resend, ...(owed.via !== undefined ? { via: owed.via } : {}),
    })
  }
  const notAfter = ackNotAfterOf(a, horizonMs)
  if (a.sent || when >= notAfter) return null
  return structuredClone({
    digest, kind, envelope: a.envelope, type: ACK_TYPE, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at, notAfter,
    ...(a.held !== undefined ? { held: a.held } : a.nextAttemptAt !== undefined ? { nextAttemptAt: a.nextAttemptAt } : {}),
    ...(a.via !== undefined ? { via: a.via } : {}),
  })
}

/** Everything the holder keeps for transport at `when`: the outbox items
 *  by due time, then digest, then the unsent acks by effect digest. */
/** The accepted documents not yet terminal and not due to be given up, in
 *  digest order (Delivery RLTP-DEL-6150): for binding answers only. */
function answerableEntries (state: Readonly<HolderState>, _when: Millis, live: (it: Readonly<OutboxItem>) => boolean): AnswerableEntry[] {
  const out: AnswerableEntry[] = []
  for (const d of Object.keys(state.outbox).sort()) {
    const it = state.outbox[d]
    if (it.adopted === true || triasOf(it) !== 'accepted' || !live(it)) continue
    out.push(structuredClone({ digest: d, kind: 'document' as const, envelope: outboxEnvelope(d, it), recipient: it.recipient, since: it.history[0].at, held: heldOf(it) }))
  }
  return out
}

function transportEntries (state: Readonly<HolderState>, when: Millis, horizonMs: number): TransportEntry[] {
  const out: TransportEntry[] = []
  const order = Object.keys(state.outbox).sort((a, b) =>
    ((state.outbox[a].nextAttemptAt ?? 0) - (state.outbox[b].nextAttemptAt ?? 0)) || (a < b ? -1 : a > b ? 1 : 0))
  for (const d of order) {
    const e = transportEntryOf(state, 'document', d, when, horizonMs)
    if (e) out.push(e)
  }
  // the effect of each ack digest, found once: a lookup per ack, not a scan of all effects
  const acks = ackEffects(state)
  for (const d of Object.keys(state.effects).sort()) {
    const a = state.effects[d].ack
    if (a === null) continue
    const e = transportEntryOf(state, 'ack', a.digest, when, horizonMs, undefined, acks)
    if (e) out.push(e)
  }
  // the duplicates' answers due, each its own entry beside the retries
  for (const d of Object.keys(state.effects).sort()) {
    const a = state.effects[d].ack
    if (a === null || a.due === undefined) continue
    for (const owed of a.due) {
      const e = transportEntryOf(state, 'ack', a.digest, when, horizonMs, owed.n, acks)
      if (e) out.push(e)
    }
  }
  return out
}

/**
 * Build an engine over the ports and modules: resolves and probes
 * WebCrypto, freezes the registries (duplicate command names, task URIs
 * or duty kinds throw), and initialises an empty store with the empty
 * state at the current codec.
 */
export async function createEngine (ports: EnginePorts, modules: readonly HolderModule[], opts: EngineOptions = {}): Promise<Engine> {
  // the port choice, once, before anything waits: exactly `store`. A record store is no port of a holder
  // (a holder over one is opened through `./rows`, rows.ts)
  if (ports === null || typeof ports !== 'object') throw new TypeError('createEngine needs a store and keys')
  if ('records' in ports) throw new TypeError('createEngine takes a store; a record store is no port of a holder')
  const store = ports.store
  if (!store || !ports.keys) throw new TypeError('createEngine needs a store and keys')
  return openEngine(() => oneValue(store), ports, modules, opts)
}

/**
 * Internal, in no entry point: an engine over a persistence of this library other than the store port
 * (rows.ts, and the rows test factories of testing.ts). The ports name neither `store` nor `records`.
 */
export async function createEngineOn (persistence: PersistenceOf, ports: Omit<EnginePorts, 'store'>, modules: readonly HolderModule[], opts: EngineOptions = {}): Promise<Engine> {
  if (typeof persistence !== 'function') throw new TypeError('createEngineOn needs a persistence')
  if (ports === null || typeof ports !== 'object') throw new TypeError('createEngineOn needs keys')
  if ('store' in ports || 'records' in ports) throw new TypeError('createEngineOn takes no store and no record store: its persistence is the one way')
  if (!ports.keys) throw new TypeError('createEngineOn needs keys')
  return openEngine(persistence, ports, modules, opts)
}

async function openEngine (persistence: PersistenceOf, ports: Omit<EnginePorts, 'store'>, modules: readonly HolderModule[], opts: EngineOptions): Promise<Engine> {
  const crypto = await resolveCrypto(ports.crypto)
  const engine = new HolderEngine(persistence, ports, crypto, modules, opts)
  await engine.load()
  return engine
}
