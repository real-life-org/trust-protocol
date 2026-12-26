// GENERATED from lib/dist by scripts/build-simulator-lib.mjs — DO NOT EDIT.
// Source of truth: lib/src/*.ts. CI enforces freshness (--check).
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
import { jcs, b64uOf } from './core.js';
import { ANSWERS_DUE_MAX, outboxEnvelope, heldOf, triasOf } from './state.js';
import { reportFault } from './ports.js';
import { CryptoUnavailableError, InfraError } from './results.js';
import { randomEntropy } from './entropy.js';
import { ED_PKCS8, X_PKCS8 } from './keys-seed.js';
import { freezeDeep } from './util-freeze.js';
import { OverCapacity, WriteRefused, oneValue, steppedTo } from './engine-persistence.js';
import { ACK_TYPE } from './ack.js';
import { challengeAged } from './encounter.js';
import { findContact } from './trust/state.js';
import { ackOutbound, handlerPrepared, isTaskRefusal, markDelivered, prepareReceive } from './receive.js';
import { isTaskDiscarded, tupleByRkid } from './receive.js';
import { ASIDE_AGAIN, ONE_PIECE, ResumeRoom, budgetOf, differ, moved, pieceKey, rowsIn } from './resume-room.js';
import { expiry, leaving, without } from './tick-room.js';
/** The Encounter latch exception (receive.ts TaskRefusal): a latch state
 *  differs from its base in encounter.challenges alone; every challenge it
 *  keeps is byte-identical, and every one it removes is aged at `when`, the
 *  commit's authoritative time (Encounter 5190, 5260). Anything else is a
 *  programming error and throws. */
function checkLatch(base, latch, when) {
    for (const k of Object.keys(base)) {
        if (k === 'encounter')
            continue;
        if (base[k] !== latch[k])
            throw new Error(`engine: an aging latch changed ${k}`);
    }
    const e = base.encounter, l = latch.encounter;
    for (const k of Object.keys(e)) {
        if (k !== 'challenges' && e[k] !== l[k])
            throw new Error(`engine: an aging latch changed encounter.${k}`);
    }
    for (const [v, c] of Object.entries(l.challenges)) {
        if (!Object.hasOwn(e.challenges, v))
            throw new Error('engine: an aging latch added a challenge');
        if (jcs(c) !== jcs(e.challenges[v]))
            throw new Error(`engine: an aging latch changed the challenge ${v}`);
    }
    for (const [v, c] of Object.entries(e.challenges)) {
        if (!Object.hasOwn(l.challenges, v) && !challengeAged(c.tCh, when))
            throw new Error(`engine: an aging latch removed the unaged challenge ${v}`);
    }
}
const gatedRefusalHolds = [true, true];
void gatedRefusalHolds;
// ── defaults ───────────────────────────────────────────────────────────
const DAY = 86_400_000;
/** Defaults of the retry policy and the retention it implies. */
export const ENGINE_DEFAULTS = Object.freeze({
    /** 30 s, doubling, at most 6 h */
    backoff: (attempt) => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 6 * 3_600_000),
    /** P7D, inside Delivery's give-up range [P1D, P90D]; the only give-up */
    horizonMs: 7 * DAY,
    commitAttempts: 8,
    /** max(P90D, horizonMs) with the default horizon */
    retentionMs: 90 * DAY,
});
/** Delivery's give-up range for horizonMs: [P1D, P90D]. */
const HORIZON_MIN = DAY;
const HORIZON_MAX = 90 * DAY;
/** The prefix of the actIds of gated acts, and of the input hash in their journal entries. `act` takes no id
 *  under it, so an id of a gated act is the engine's. */
export const GATED_PREFIX = 'gated:';
const BUILTIN = ['tick', 'resume', 'report', 'receive'];
/** As many reports as one `reportBatch` takes: a batch is one turn of the engine's queue, and its reports are applied
 *  without a pause between them. */
export const REPORT_BATCH_MAX = 256;
const TASK_URI = /^[a-z][a-z0-9+.-]*:\S+\/[0-9]+\.[0-9]+$/;
// ── helpers ────────────────────────────────────────────────────────────
const ALGORITHMS = ['Ed25519', 'X25519', 'HKDF', 'HMAC', 'AES-GCM', 'SHA-256'];
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
/** Resolves the WebCrypto handle and probes every algorithm the library uses. */
async function resolveCrypto(c) {
    const h = c ?? globalThis.crypto;
    const S = h?.subtle;
    if (!S || typeof S.importKey !== 'function' || typeof S.digest !== 'function')
        throw new CryptoUnavailableError(['subtle', ...ALGORITHMS]);
    const k = new Uint8Array(32).fill(1);
    const probes = {
        Ed25519: () => S.importKey('pkcs8', concat(ED_PKCS8, k), { name: 'Ed25519' }, false, ['sign']),
        X25519: () => S.importKey('pkcs8', concat(X_PKCS8, k), { name: 'X25519' }, false, ['deriveBits']),
        HKDF: () => S.importKey('raw', k, 'HKDF', false, ['deriveBits']),
        HMAC: () => S.importKey('raw', k, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
        'AES-GCM': () => S.importKey('raw', k, { name: 'AES-GCM' }, false, ['encrypt']),
        'SHA-256': () => S.digest('SHA-256', k),
    };
    const ok = await Promise.all(ALGORITHMS.map(async (a) => { try {
        await probes[a]();
        return true;
    }
    catch {
        return false;
    } }));
    const missing = ALGORITHMS.filter((_, i) => !ok[i]);
    if (missing.length)
        throw new CryptoUnavailableError(missing);
    return h;
}
const te = new TextEncoder();
/** The stack's document digest (u + multihash sha2-256 over JCS), on the resolved handle. */
const digestOf = async (S, x) => 'u' + b64uOf(concat(Uint8Array.from([0x12, 0x20]), new Uint8Array(await S.digest('SHA-256', te.encode(jcs(x))))));
/** Drops undefined object members (as JSON does) without hiding what jcs refuses. */
const dropUndefined = (x) => {
    if (x === null || typeof x !== 'object')
        return x;
    if (Object.getOwnPropertySymbols(x).length > 0)
        return x;
    if (Array.isArray(x)) {
        if (Object.getOwnPropertyNames(x).length !== x.length + 1)
            return x;
        for (let i = 0; i < x.length; i++)
            if (!(i in x))
                return x;
        return x.map(dropUndefined);
    }
    const proto = Object.getPrototypeOf(x);
    if (proto !== null && proto !== Object.prototype)
        return x;
    if (Object.getOwnPropertyNames(x).length !== Object.keys(x).length)
        return x;
    // own data properties, never assignment: a "__proto__" key stays a key
    // (assignment would hit the inherited setter and change the prototype)
    const out = {};
    for (const [k, v] of Object.entries(x)) {
        if (v !== undefined)
            Object.defineProperty(out, k, { value: dropUndefined(v), enumerable: true, writable: true, configurable: true });
    }
    return out;
};
/** The act input as bound at the call: canonical JSON, deep-frozen. A
 *  "__proto__" member is an ordinary key throughout: jcs serializes own
 *  keys (Object.keys) and JSON.parse defines own data properties, so it is
 *  hashed, journaled and handed to prepare/apply like any other key. */
const bindInput = (x) => freezeDeep(JSON.parse(jcs(x === undefined ? null : dropUndefined(x))));
/** A report as the caller hands it in, bound, and of the form of one, before anything is applied and whatever document
 *  it names. What is none throws. */
function reportInput(x) {
    const bound = bindInput(x), fault = reportFault(bound);
    if (fault !== null)
        throw new TypeError(`not a delivery report: ${fault}`);
    return bound;
}
/**
 * Which of the first `taken` reports say where a document waits and are overtaken: the next report about the same
 * document says again that it waits, whatever the reasons. (Every other report ends the waiting: an accepted
 * document is never submitted again.) A report about the answer to a duplicate says nothing of the acknowledgement's
 * own waiting; `resend` on a document of the outbox means nothing, as in #reportDef.
 */
function overtaken(state, reports, taken) {
    const past = new Set();
    /** the documents of which the next report says that they wait */
    const waits = new Set();
    for (let i = taken - 1; i >= 0; i--) {
        const { digest, status, resend } = reports[i];
        if (resend !== undefined && !Object.hasOwn(state.outbox, digest))
            continue;
        if (status !== 'awaiting-transport')
            waits.delete(digest);
        else if (waits.has(digest))
            past.add(i);
        else
            waits.add(digest);
    }
    return past;
}
/** As many duplicates' answers as a holder keeps due for one document at once, each for a line of its own. */
export { ANSWERS_DUE_MAX };
const sameLine = (x, y) => x === undefined ? y === undefined : y !== undefined && x.domain === y.domain && x.nonce === y.nonce;
/** The line an app names at reception, read once into a value of the engine's own: two texts of 1 to 512
 *  characters. Absent options, or none named: undefined. Anything else is the caller's fault and throws. */
function viaOf(opts) {
    if (opts === undefined)
        return undefined;
    if (opts === null || typeof opts !== 'object')
        throw new TypeError('receive: opts is an object');
    const v = opts.via;
    if (v === undefined)
        return undefined;
    if (v === null || typeof v !== 'object')
        throw new TypeError('receive: via is { domain, nonce }');
    const { domain, nonce } = v;
    // a text the codec can keep: a lone surrogate is none (it would be taken here and fail at the write)
    const text = (x) => typeof x === 'string' && x.length > 0 && [...x].length <= 512 && !/\p{Surrogate}/u.test(x);
    if (!text(domain) || !text(nonce))
        throw new TypeError('receive: via names its domain and its nonce, each a text of 1 to 512 characters');
    return Object.freeze({ domain, nonce });
}
/** when + ceil(delay), clamped to safe integer milliseconds. */
/** Among the times #run works with: there is work to do now. It is earlier than every deadline and equal to none,
 *  so no deadline is taken for it; the result of a call names the call's time in its place. */
const AT_ONCE = -Infinity;
const dueAt = (when, delay) => {
    const d = Number.isNaN(delay) ? 0 : Math.max(0, Math.ceil(delay));
    return Math.min(when + d, Number.MAX_SAFE_INTEGER);
};
/** A port whose rejections become InfraError(code); InfraError passes as is. */
function guard(port, names, code, wrapResult) {
    const out = {};
    for (const n of names) {
        out[n] = async (...args) => {
            let r;
            try {
                r = await port[n].apply(port, args);
            }
            catch (e) {
                throw e instanceof InfraError ? e : new InfraError(code, `${code}: ${n} failed`, { cause: e });
            }
            return wrapResult ? wrapResult(r) : r;
        };
    }
    return Object.freeze(out);
}
const asked = () => ({ pending: new Map() });
/** The events of a commit, numbered under its commitSeq from `from` on, deep-frozen. */
const eventsOf = (drafts, seq, from, actId) => freezeDeep(drafts.map((e, i) => ({ ...e, eventId: `${seq}.${from + i}`, commitSeq: seq, ...(actId !== undefined ? { actId } : {}) })));
const inc = (d) => (BigInt(d) + 1n).toString();
const releaseOf = (state) => (rkid) => {
    if (state.addresses.tombstones.includes(rkid))
        return { status: 'retired' };
    if (!Object.hasOwn(state.addresses.keys, rkid))
        return { status: 'unknown' };
    const k = state.addresses.keys[rkid];
    return k.retiredAt !== undefined ? { status: 'retired' } : { status: 'live', label: k.label };
};
const isRefusal = (r) => r?.ok === false;
/** The effect cache with the stored acks' recipients renamed. */
function renameAcks(effects, renames) {
    let out = null;
    for (const [d, e] of Object.entries(effects)) {
        let a = e.ack;
        if (!a)
            continue;
        for (const r of renames) {
            if (r.from.includes(a.recipient.contactId) && (r.rkids === null || r.rkids.includes(a.recipient.via ?? a.recipient.rkid)))
                a = { ...a, recipient: { ...a.recipient, contactId: r.to } };
        }
        if (a !== e.ack)
            (out ??= { ...effects })[d] = { ...e, ack: a };
    }
    return out ?? effects;
}
/** Whom a piece of work is toward: the one entry that every id of `ids` names. None where they name several, or
 *  one that is no entry (a member of a group nobody met, a contact removed). */
function toward(state, ids) {
    const found = new Set(ids.map((id) => findContact(state, id)?.id));
    const [one] = found;
    return found.size === 1 && one !== undefined ? { contactId: one } : {};
}
/** The contact whose relationship holds the tuple of the own key `rkid`, if one does. */
const keyed = (state, rkid) => tupleByRkid(state, rkid)?.rel.contactId;
const closedError = () => new InfraError('closed', 'the holder was closed');
const checkWhen = (when) => {
    if (!Number.isSafeInteger(when) || when < 0)
        throw new TypeError(`when must be non-negative integer milliseconds, got ${String(when)}`);
};
/** How long after a resume the tick is due that finds something to do then (#tickOwed). A later time than the resume's,
 *  because at its own time an app calls the resume alone again; and far enough behind it that one which reads its clock
 *  anew before each of these calls sees a later time too. */
const TICK_AFTER = 1000;
/** The events of the pieces a round sets aside: those it found, and those of the round before whose commit was
 *  refused for them. */
const oversized = (aside, room) => [...[...aside.values()].filter((x) => !x.told), ...room.aside.filter((x) => !aside.has(pieceKey(x.piece)))].map((a) => ({ type: 'work.oversized', ...a.piece }));
/** A duty's dueAt; absent counts as 0 (due always). */
const dutyDue = (d) => (Number.isSafeInteger(d.dueAt) ? d.dueAt : 0);
/** Due, and not waiting on a head its handler's awaitHolds denies (none: waits forever). */
const dutyRunnable = (d, h, state, when) => {
    if (dutyDue(d) > when)
        return false;
    const awaits = d.awaitHead;
    return typeof awaits !== 'string' || (h.awaitHolds?.(state, d) ?? false);
};
const isHalt = (r) => r?.halt === true;
/** Whether two states are the same object in every member but those named. */
const sameBut = (a, b, but) => [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => but.includes(k) || a[k] === b[k]);
const actResult = (r) => {
    if (isHalt(r))
        throw new Error('engine: an act does not halt');
    return r.ok ? { ok: true, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) } : r;
};
// ── the engine ─────────────────────────────────────────────────────────
class HolderEngine {
    registry;
    /** how the state is read, opened, committed and settled (engine-persistence.ts) */
    #persistence;
    #ports;
    /** the ports a preparation sees, rejections typed (InfraError) */
    #keys;
    #log;
    #access;
    #crypto;
    #entropy;
    #policy;
    #commands;
    #tasks;
    #duties;
    #sweeps;
    #openings;
    /** the opening steps the resume goes on without where their commit is too large, and when it is due for them again */
    #mayWait;
    #acks;
    #failures;
    #ownRetries;
    #keepKeys;
    #released;
    #retain;
    #discard;
    #accepted;
    #alive;
    #heeds;
    #changed;
    #withholds;
    #elsewhere;
    #deadlines;
    #builtins;
    #check;
    #budget;
    #tickBudget;
    /** what the engine knows between the rounds of its resumes, and of its ticks */
    #resumes = new Map();
    #ticks = new Map();
    /** what a tick would do failed, in the tick or in the question for it: until when no host is told to tick for it
     *  again (#tickAt) */
    #failing;
    #accessFrom;
    #gate;
    #listeners = new Set();
    #chain = Promise.resolve();
    /** a commit whose outcome is unknown, settled before the next operation */
    #unsettled = null;
    /** the stock contradicts itself (a rows test stock, engine-rows.ts): set where the damage is found, also
     *  where a caller swallows the error; every later operation rejects `store-damaged`. `oneValue` never sets it */
    #damaged = null;
    /** close() was called: nothing more runs, nothing issued authorizes */
    #closed = false;
    /** a resume of this engine completed (and none threw since) */
    #resumed = false;
    /** the transport entries this engine issued (RLTP-DEL-6130) */
    #issued = new WeakSet();
    constructor(persistence, ports, crypto, modules, opts = {}) {
        if (opts.check !== undefined && typeof opts.check !== 'function')
            throw new TypeError('check must be a function');
        this.#check = opts.check;
        if (opts.accessFrom !== undefined && typeof opts.accessFrom !== 'function')
            throw new TypeError('accessFrom must be a function');
        this.#accessFrom = opts.accessFrom;
        if (opts.gate !== undefined) {
            // every part is read once, checked, and bound to the object it came on. Nothing is looked up again when an
            // act runs, and an object literal, a class instance with private members and a port that keeps its state
            // beside its method all find themselves as `this`
            const g = opts.gate;
            if (g === null || typeof g !== 'object')
                throw new TypeError('gate needs defs, a transport with post, and a clock');
            const gateDefs = g.defs, transport = g.transport, now = g.now;
            const post = transport !== null && typeof transport === 'object' ? transport.post : undefined;
            if (gateDefs === null || typeof gateDefs !== 'object' || typeof post !== 'function' || typeof now !== 'function') {
                throw new TypeError('gate needs defs, a transport with post, and a clock');
            }
            const defs = Object.create(null);
            for (const [name, d] of Object.entries(gateDefs)) {
                const prepare = d?.prepare, apply = d?.apply;
                if (typeof apply !== 'function' || (prepare !== undefined && typeof prepare !== 'function'))
                    throw new TypeError(`gated act ${name} needs an apply function`);
                defs[name] = Object.freeze({
                    ...(typeof prepare === 'function' ? { prepare: prepare.bind(d) } : {}),
                    apply: apply.bind(d),
                });
            }
            this.#gate = Object.freeze({
                defs: Object.freeze(defs),
                transport: Object.freeze({ post: post.bind(transport) }),
                now: now.bind(g),
            });
        }
        this.#ports = ports;
        this.#crypto = crypto;
        this.#entropy = ports.entropy ?? randomEntropy(crypto);
        this.#persistence = persistence({ entropy: this.#entropy, subtle: crypto.subtle });
        this.#budget = opts.resumeBudget ?? budgetOf(this.#persistence.capacity);
        this.#tickBudget = opts.tickBudget ?? budgetOf(this.#persistence.capacity);
        const r = ports.retry ?? {};
        const horizonMs = r.horizonMs ?? ENGINE_DEFAULTS.horizonMs;
        const backoff = r.backoff ?? ENGINE_DEFAULTS.backoff;
        const commitAttempts = r.commitAttempts ?? ENGINE_DEFAULTS.commitAttempts;
        if (!Number.isSafeInteger(horizonMs) || horizonMs < HORIZON_MIN || horizonMs > HORIZON_MAX)
            throw new RangeError(`retry.horizonMs must be integer ms within [P1D, P90D], got ${horizonMs}`);
        if (typeof backoff !== 'function')
            throw new RangeError('retry.backoff must be a function');
        for (let n = 1; n <= 3; n++) {
            const d = backoff(n);
            if (typeof d !== 'number' || !Number.isFinite(d) || d < 0)
                throw new RangeError(`retry.backoff(${n}) must be a finite non-negative number, got ${d}`);
        }
        if (!Number.isSafeInteger(commitAttempts) || commitAttempts < 1)
            throw new RangeError('retry.commitAttempts must be a positive integer');
        this.#policy = Object.freeze({ backoff, horizonMs, commitAttempts, retentionMs: Math.max(ENGINE_DEFAULTS.retentionMs, horizonMs) });
        const carrierKey = (k) => Object.freeze({ principal: k.principal, sign: guard(k, ['sign'], 'key-provider').sign });
        const base = guard(ports.keys, ['anchorOf', 'sign', 'agree'], 'key-provider');
        // serviceIdentity (lib 0.13.0) is needed by a founding alone: a provider
        // without it starts, and a founding names what is missing
        const serviceIdentity = typeof ports.keys.serviceIdentity === 'function'
            ? guard(ports.keys, ['serviceIdentity'], 'key-provider').serviceIdentity
            : async () => { throw new InfraError('key-provider', 'key-provider: serviceIdentity is not provided; a founding needs it (lib 0.13.0)'); };
        const contentKey = typeof ports.keys.contentKey === 'function'
            ? guard(ports.keys, ['contentKey'], 'key-provider').contentKey
            : async () => { throw new InfraError('key-provider', 'key-provider: contentKey is not provided; a founding needs it (lib 0.13.0)'); };
        // sharedConnectMessaging (shared-connect on the holder) is needed by the shared-connect
        // module alone; a provider without it starts, and the module refuses
        // `keys-missing`
        const sharedConnectMessaging = typeof ports.keys.sharedConnectMessaging === 'function'
            ? guard(ports.keys, ['sharedConnectMessaging'], 'key-provider').sharedConnectMessaging
            : undefined;
        // loginLogKey (the login at services) is needed by `login.confirm` alone; a provider without it starts, and
        // the confirmation refuses `keys-missing`
        const loginLogKey = typeof ports.keys.loginLogKey === 'function'
            ? guard(ports.keys, ['loginLogKey'], 'key-provider').loginLogKey
            : undefined;
        this.#keys = Object.freeze({
            anchorOf: base.anchorOf, sign: base.sign, agree: base.agree, serviceIdentity, contentKey,
            carrierPrincipal: guard(ports.keys, ['carrierPrincipal'], 'key-provider', carrierKey).carrierPrincipal,
            ...(sharedConnectMessaging ? { sharedConnectMessaging } : {}),
            ...(loginLogKey ? { loginLogKey } : {}),
        });
        if (ports.log)
            this.#log = guard(ports.log, ['head', 'at', 'append'], 'log');
        if (ports.access)
            this.#access = guard(ports.access, ['memberships', 'membership'], 'access');
        const commands = new Map();
        const tasks = new Map();
        const duties = new Map();
        const sweeps = new Map();
        const openings = [], mayWait = new Map();
        const acks = new Map();
        const failures = new Map();
        const ownRetries = new Set();
        const keepKeys = [];
        const released = [];
        const retain = [];
        const discard = [];
        const accepted = [];
        const alive = [];
        const heeds = [];
        const changed = [];
        const withholds = [];
        let elsewhere = null;
        const deadlines = [];
        const names = new Set();
        for (const m of modules) {
            if (!m || typeof m.name !== 'string' || !m.name)
                throw new TypeError('a module needs a name');
            if (names.has(m.name))
                throw new Error(`duplicate module ${m.name}`);
            names.add(m.name);
            for (const [name, def] of Object.entries(m.commands ?? {})) {
                if (commands.has(name) || BUILTIN.includes(name))
                    throw new Error(`duplicate command ${name} (module ${m.name})`);
                if (typeof def?.apply !== 'function' || typeof def.human !== 'boolean')
                    throw new TypeError(`command ${name} (module ${m.name}) needs human and apply`);
                // a frozen copy with everything the def carries: `prepare` and `apply` are called on it, so a def that
                // reads its own members through `this` finds them
                commands.set(name, Object.freeze({ ...def }));
            }
            for (const [uri, h] of Object.entries(m.tasks ?? {})) {
                if (!TASK_URI.test(uri))
                    throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`);
                if (uri === ACK_TYPE)
                    throw new Error(`${uri} is built in: acks take the common path (module ${m.name})`);
                if (tasks.has(uri))
                    throw new Error(`duplicate task ${uri} (module ${m.name})`);
                if (typeof h?.apply !== 'function' || typeof h.decode !== 'function')
                    throw new TypeError(`task ${uri} (module ${m.name}) needs decode and apply`);
                if (h.proof !== 'absent' && h.proof !== 'required')
                    throw new TypeError(`task ${uri} (module ${m.name}) needs its proof declaration: 'absent' or 'required'`);
                if (h.channel !== undefined && typeof h.channel !== 'function')
                    throw new TypeError(`task ${uri} (module ${m.name}): channel must be a function`);
                if (h.pinned !== undefined && (h.pinned !== true || h.channel !== undefined))
                    throw new TypeError(`task ${uri} (module ${m.name}): pinned is true or absent, and only under the tuple binding`);
                if (h.anyTuple !== undefined && (h.anyTuple !== true || h.channel !== undefined || h.pinned !== undefined))
                    throw new TypeError(`task ${uri} (module ${m.name}): anyTuple is true or absent, only under the tuple binding, and not beside pinned`);
                tasks.set(uri, Object.freeze({ ...h }));
            }
            for (const [kind, h] of Object.entries(m.duties ?? {})) {
                if (duties.has(kind))
                    throw new Error(`duplicate duty ${kind} (module ${m.name})`);
                if (typeof h?.apply !== 'function')
                    throw new TypeError(`duty ${kind} (module ${m.name}) needs apply`);
                if (!Number.isSafeInteger(h.v) || h.v < 1)
                    throw new TypeError(`duty ${kind} (module ${m.name}) needs its version v, a positive integer`);
                if (h.awaitHolds !== undefined && typeof h.awaitHolds !== 'function')
                    throw new TypeError(`duty ${kind} (module ${m.name}): awaitHolds must be a function`);
                duties.set(kind, Object.freeze({ ...h }));
            }
            for (const [name, h] of Object.entries(m.opening ?? {})) {
                if (openings.some(([n]) => n === name) || BUILTIN.includes(name))
                    throw new Error(`duplicate opening step ${name} (module ${m.name})`);
                if (typeof h?.apply !== 'function' || h.human !== false)
                    throw new TypeError(`opening step ${name} (module ${m.name}) needs apply and is not human`);
                if (h.tooLargeAgain !== undefined && !(Number.isSafeInteger(h.tooLargeAgain) && h.tooLargeAgain > 0))
                    throw new TypeError(`opening step ${name} (module ${m.name}): tooLargeAgain must be a positive number of milliseconds`);
                if (h.tooLargeAgain !== undefined)
                    mayWait.set(name, h.tooLargeAgain);
                openings.push([name, Object.freeze({ ...h, still: true })]);
            }
            for (const [name, h] of Object.entries(m.sweeps ?? {})) {
                if (sweeps.has(name))
                    throw new Error(`duplicate sweep ${name} (module ${m.name})`);
                if (typeof h?.apply !== 'function' || typeof h.prepare !== 'function' || typeof h.pending !== 'function')
                    throw new TypeError(`sweep ${name} (module ${m.name}) needs pending, prepare and apply`);
                sweeps.set(name, Object.freeze({ ...h }));
            }
            for (const [uri, h] of Object.entries(m.acks ?? {})) {
                if (!TASK_URI.test(uri))
                    throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`);
                if (acks.has(uri))
                    throw new Error(`duplicate ack handler ${uri} (module ${m.name})`);
                if (typeof h !== 'function')
                    throw new TypeError(`ack handler ${uri} (module ${m.name}) must be a function`);
                acks.set(uri, h);
            }
            for (const [uri, h] of Object.entries(m.failures ?? {})) {
                if (!TASK_URI.test(uri))
                    throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`);
                if (failures.has(uri))
                    throw new Error(`duplicate failure handler ${uri} (module ${m.name})`);
                if (typeof h !== 'function')
                    throw new TypeError(`failure handler ${uri} (module ${m.name}) must be a function`);
                failures.set(uri, h);
            }
            for (const uri of m.ownRetries ?? []) {
                if (!TASK_URI.test(uri))
                    throw new Error(`not a full task URI with version: ${uri} (module ${m.name})`);
                ownRetries.add(uri);
            }
            if (m.keepKeys !== undefined) {
                if (typeof m.keepKeys !== 'function')
                    throw new TypeError(`keepKeys (module ${m.name}) must be a function`);
                keepKeys.push(m.keepKeys);
            }
            if (m.released !== undefined) {
                if (typeof m.released !== 'function')
                    throw new TypeError(`released (module ${m.name}) must be a function`);
                released.push(m.released);
            }
            if (m.retain !== undefined) {
                if (typeof m.retain !== 'function')
                    throw new TypeError(`retain (module ${m.name}) must be a function`);
                retain.push({ name: m.name, retain: m.retain });
            }
            if (m.discard !== undefined) {
                if (typeof m.discard !== 'function')
                    throw new TypeError(`discard (module ${m.name}) must be a function`);
                discard.push({ name: m.name, discard: m.discard });
            }
            if (m.deadlines !== undefined) {
                if (typeof m.deadlines !== 'function')
                    throw new TypeError(`deadlines (module ${m.name}) must be a function`);
                deadlines.push(m.deadlines);
            }
            if (m.withholds !== undefined) {
                if (typeof m.withholds !== 'function')
                    throw new TypeError(`withholds (module ${m.name}) must be a function`);
                withholds.push(m.withholds);
            }
            if (m.changed !== undefined) {
                if (typeof m.changed !== 'function')
                    throw new TypeError(`changed (module ${m.name}) must be a function`);
                changed.push(m.changed);
            }
            if (m.elsewhere !== undefined) {
                if (typeof m.elsewhere?.admits !== 'function' || typeof m.elsewhere.keep !== 'function')
                    throw new TypeError(`elsewhere (module ${m.name}) must be {admits, keep}`);
                if (elsewhere !== null)
                    throw new Error(`elsewhere is registered twice (module ${m.name})`);
                elsewhere = m.elsewhere;
            }
            if (m.accepted !== undefined) {
                if (typeof m.accepted !== 'function')
                    throw new TypeError(`accepted (module ${m.name}) must be a function`);
                accepted.push(m.accepted);
            }
            if (m.alive !== undefined) {
                if (typeof m.alive !== 'function')
                    throw new TypeError(`alive (module ${m.name}) must be a function`);
                alive.push(m.alive);
                if (m.heedsAlive !== undefined && typeof m.heedsAlive !== 'function')
                    throw new TypeError(`heedsAlive (module ${m.name}) must be a function`);
                heeds.push(m.heedsAlive ?? (() => true));
            }
        }
        this.#commands = commands;
        for (const name of Object.keys(this.#gate?.defs ?? {})) {
            if (commands.has(name) || BUILTIN.includes(name))
                throw new Error(`the gated act ${name} is also a command`);
        }
        // an opening step commits as an act under its name: no command and no gated act shares it, whichever module
        // was registered first
        for (const [name] of openings) {
            if (commands.has(name) || Object.hasOwn(this.#gate?.defs ?? {}, name))
                throw new Error(`duplicate opening step ${name}: also a command or a gated act`);
        }
        this.#tasks = tasks;
        this.#duties = duties;
        this.#sweeps = sweeps;
        this.#openings = openings;
        this.#mayWait = mayWait;
        this.#acks = acks;
        this.#failures = failures;
        this.#ownRetries = ownRetries;
        this.#keepKeys = Object.freeze(keepKeys);
        this.#released = Object.freeze(released);
        this.#deadlines = Object.freeze(deadlines);
        this.#retain = Object.freeze(retain);
        this.#discard = Object.freeze(discard);
        this.#accepted = Object.freeze(accepted);
        this.#alive = Object.freeze(alive);
        this.#heeds = Object.freeze(heeds);
        this.#changed = Object.freeze(changed);
        this.#withholds = Object.freeze(withholds);
        this.#elsewhere = elsewhere;
        this.#builtins = Object.freeze({ tick: this.#tickDef(), resume: this.#resumeDef(), report: this.#reportDef(), receive: this.#receiveDef() });
        this.registry = Object.freeze({
            commands: Object.freeze([...commands.keys()]),
            tasks: Object.freeze([...tasks.keys()]),
            duties: Object.freeze([...duties.keys()]),
            sweeps: Object.freeze([...sweeps.keys()]),
        });
    }
    // ── loading ──────────────────────────────────────────────────────────
    /** The state last decoded, under its version. A store never reuses a version token (ports.ts, no
     *  ABA), so the same token names the same content: the decoded, frozen state is taken again instead of
     *  decoding the stored JSON once more. Every view and every act reads the whole state, so without it
     *  the cost of each call grows with everything the holder keeps. */
    #decoded = null;
    async #read() {
        // the version first: under the token decoded last, the snapshot's state is not read at all, so a store
        // that forms it on access (ports.ts) parses nothing. Only the queue reads and writes the cache, one
        // operation at a time, so it is the same before and after the read
        const kept = this.#decoded;
        let got;
        try {
            got = await this.#persistence.read(kept === null ? null : kept.version);
        }
        catch (e) {
            throw this.#noteDamage(e);
        }
        if (got.hit)
            return { state: kept.state, version: got.version };
        // the stored state as the persistence admits it: decoded, validated, deep-frozen (and refused as
        // "the store holds no state" where it is null)
        const state = got.admitted();
        this.#keep(got.version, state);
        return { state, version: got.version };
    }
    /** The one place a state read from the stock becomes the cache: by a read, or handed over by the opening. */
    #keep(version, state) {
        this.#decoded = version === null ? null : { version, state };
    }
    /** Initialise an empty store with the empty state, or check the stored one decodes. What the opening admitted
     *  under the token it read it at becomes the cache, as a read would have made it: the first read under that
     *  token is a hit, and a stock that moved meanwhile is loaded by its new token as for any read. */
    async load() {
        const opened = await this.#persistence.open();
        if (opened !== null)
            this.#keep(opened.version, opened.state);
    }
    // ── the queue ────────────────────────────────────────────────────────
    /** The error as it is; a `store-damaged` locks the engine first (#damaged). */
    #noteDamage(e) {
        if (e instanceof InfraError && e.code === 'store-damaged' && this.#damaged === null)
            this.#damaged = e;
        return e;
    }
    #lockedError() {
        return new InfraError('store-damaged', 'the stock is damaged; this engine runs nothing more', { cause: this.#damaged });
    }
    #enqueue(fn) {
        if (this.#closed)
            return Promise.reject(closedError());
        const p = this.#chain.then(async () => {
            if (this.#closed)
                throw closedError();
            if (this.#damaged !== null)
                throw this.#lockedError();
            await this.#settle();
            return fn();
        });
        this.#chain = p.then(() => undefined, () => undefined);
        return p;
    }
    async #settle() {
        const u = this.#unsettled;
        if (!u)
            return;
        // a read that throws leaves the commit unsettled: the waiting call fails before it runs, the next one settles
        let landed;
        try {
            landed = await this.#persistence.settle(u, () => this.#read());
        }
        catch (e) {
            throw this.#noteDamage(e);
        }
        // decided: taken out before anything else runs, then announced once (a listener's failure or a call it
        // starts finds nothing unsettled)
        this.#unsettled = null;
        if (landed)
            this.#announce(u.commitSeq, u.events);
    }
    #announce(commitSeq, events) {
        for (const l of [...this.#listeners]) {
            // a listener's failure (throw or rejection) neither undoes nor blocks the commit
            try {
                const r = l({ commitSeq, events });
                if (r !== null && typeof r === 'object' && typeof r.then === 'function')
                    r.then(undefined, () => undefined);
            }
            catch { /* dropped */ }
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
    async #write(version, candidate, pending, gate) {
        // everything before the commit, everything that waits included; then the question and the call with nothing
        // between them. `oneValue` prepares synchronously and is not awaited: an await there would put a turn of
        // the microtask queue between `check` and the commit (engine-store-calls.test.mjs, "closed in a microtask
        // queued by check"). `rows` prepares with waits (a digest, a read of the store), awaited here, before the
        // question; whatever close() did meanwhile, the question below sees it
        let write;
        try {
            const w = this.#persistence.prepareWrite(version, candidate);
            write = w instanceof Promise ? await w : w;
        }
        catch (e) {
            throw this.#noteDamage(e);
        }
        if (gate)
            gate.open();
        let res;
        try {
            res = await write.commit();
        }
        catch (e) {
            // nothing of it stands: no outcome to settle
            if (e instanceof WriteRefused)
                throw this.#noteDamage(e.error);
            this.#unsettled = { proof: write.proof, ...pending };
            throw new InfraError('unknown-commit-outcome', undefined, { cause: e });
        }
        // the state just written, under its new token: the next read takes it without reading the store's copy.
        // The candidate's snapshot (Candidate, engine-persistence.ts) is taken here and only here, once the commit
        // answered `ok`; where it throws, the commit stands and the next read loads the stock
        if (res.ok) {
            try {
                this.#decoded = { version: res.version, state: candidate.snapshot() };
            }
            catch {
                this.#decoded = null;
            }
        }
        return res;
    }
    // ── the four steps ───────────────────────────────────────────────────
    /** `input` is already bound (bindInput); `inputHash` its journal hash for human acts. */
    async #run(def, op, input, when, actId, inputHash, gate) {
        /** a replay's give-up work (below): its timer, carried to the replay's answer */
        let replayWake;
        /** give-ups a replay ran: each moves at least one of its finitely many
         *  journaled documents to failed, so they are bounded by that number */
        let gaveUp = 0;
        for (let attempt = 1; attempt <= this.#policy.commitAttempts; attempt++) {
            // 1 — snapshot, when
            const { state, version } = await this.#read();
            let at = Math.max(when, state.lastWhen);
            if (def.human && Object.hasOwn(state.acts, actId)) {
                const rec = state.acts[actId];
                // for a gated run: an entry that is not a gated act's stands under the id (an app's act, from a journal
                // written before the prefix was kept). It is not this act's, and not another decision either
                if (gate && !rec.inputHash.startsWith(GATED_PREFIX))
                    return { ok: false, code: 'actid-foreign' };
                if (rec.inputHash !== inputHash)
                    return { ok: false, code: 'actid-conflict' };
                const events = structuredClone(rec.events);
                // the act's documents are handed out again only while live; one past
                // its sender lifetime or the horizon is given up first, in an
                // operation of its own on the engine's one commit path (as resume's
                // give-up: Delivery 6110, 6115), and is never handed out — the
                // journal's events are not announced again
                const live = [];
                const expired = [];
                for (const d of rec.outboundDigests) {
                    const it = this.#itemOf(state, d);
                    // (an adopted item is no act's document: the codec and the invariants refuse a state that says so)
                    if (it.adopted === true)
                        continue;
                    const t = triasOf(it);
                    if (t === 'delivered' || t === 'failed')
                        continue;
                    if (this.#giveUp(it, at))
                        expired.push(d);
                    else
                        live.push(d);
                }
                if (expired.length) {
                    // a commit of its own, and one of this call: under the same rule for a closed engine, without the
                    // permission to send
                    const g = await this.#run(this.#giveUpDef(), { kind: 'resume' }, expired, at, undefined, undefined, gate ? { open: gate.open } : undefined);
                    if (!isHalt(g) && g.ok && g.nextDueAt !== undefined)
                        replayWake = replayWake === undefined ? g.nextDueAt : Math.min(replayWake, g.nextDueAt);
                    // re-read: the act's documents as the give-up left them, outside
                    // the CAS budget (no conflict happened); bounded by the act's documents
                    if (gaveUp++ <= rec.outboundDigests.length)
                        attempt--;
                    continue;
                }
                // the timer as the act named it: the next attempt of its live documents
                // (and a give-up's own timer), so a repeat answers as the act did
                const soon = (t) => { if (t !== undefined && t !== null)
                    replayWake = replayWake === undefined ? t : Math.min(replayWake, t); };
                for (const d of live) {
                    const it = this.#itemOf(state, d);
                    soon(it.nextAttemptAt);
                    soon(notAfterOf(it, this.#policy.horizonMs));
                }
                return { ok: true, replayed: true, outbound: live.map((d) => this.#outboundOf(state, d)), events: freezeDeep(events), ...(replayWake !== undefined ? { nextDueAt: replayWake } : {}) };
            }
            // 2 — prepare, bound to this snapshot
            const ctx = Object.freeze({
                snapshot: state, keys: this.#keys, entropy: this.#entropy, access: this.#access ?? this.#accessFrom?.(state), log: this.#log,
                crypto: this.#crypto, when: at, release: releaseOf(state),
            });
            const value = def.prepare ? await def.prepare(ctx, input, version) : undefined;
            const prepared = Object.freeze({ value, version, commitSeq: state.commitSeq });
            // a gated run decides at the time after its preparation, never at the one before it
            if (gate?.send)
                at = Math.max(at, gate.send.fresh());
            // 3 — apply, assemble, CAS
            const r = def.apply(state, prepared, input, at);
            if (isHalt(r))
                return r;
            if (isRefusal(r)) {
                const refusal = { ok: false, code: r.code, ...(r.ref !== undefined ? { ref: r.ref } : {}) };
                if (!r.latch)
                    return refusal;
                // the Encounter latch exception: the latch and lastWhen commit, nothing else
                checkLatch(state, r.latch, at);
                const seq = inc(state.commitSeq);
                const next = { ...r.latch, commitSeq: seq, lastWhen: at };
                const candidate = this.#persistence.admit(state, next); // validates; an invalid next state throws here
                if (this.#check)
                    this.#check(state, next, op.kind === 'act' ? { ...op, events: [] } : op);
                const res = await this.#write(version, candidate, { commitSeq: seq, events: [] }, gate);
                if (!res.ok)
                    continue;
                this.#announce(seq, []);
                return refusal;
            }
            const drafts = r.outbound ?? [];
            // an opening step settles the state and nothing else: it writes no act into the journal and hands nothing
            // over (checked here, before anything is written)
            if (def.still === true && (r.state.acts !== state.acts || drafts.length > 0 || (r.emit ?? []).length > 0 || (r.release ?? []).length > 0))
                throw new Error('engine: an opening step wrote the act journal or handed something over');
            // what the commit changes in what a module derives (HolderModule.changed), said with it
            const eventDrafts = [...(r.events ?? []), ...this.#derived(state, r.state)];
            const newDuties = r.duties ?? [];
            const emit = r.emit ?? [];
            const release = r.release ?? [];
            // the documents the transition ends (Applied.close)
            const closed = {};
            for (const d of r.close ?? []) {
                const it = Object.hasOwn(r.state.outbox, d) ? r.state.outbox[d] : undefined;
                if (it === undefined || Object.hasOwn(closed, d) || triasOf(it) === 'delivered' || triasOf(it) === 'failed')
                    throw new Error(`engine: ${d} cannot be closed (not in the outbox, terminal, or named twice)`);
                const { nextAttemptAt: _, ...rest } = it;
                closed[d] = { ...rest, history: [...it.history, { status: 'failed', at, reason: 'task-expired' }] };
                eventDrafts.push({ type: 'delivery.status', digest: d, threadId: it.threadId, status: 'failed' });
            }
            // resume computes its own timer; every other operation names the duty
            // work it opened or unblocked, the app's cue to call resume
            // (on the state with the documents closed: each has its retention deadline from this commit on; and with the
            // renames followed in the acks, one of which may stand set aside)
            const effects = r.renames?.length ? renameAcks(r.state.effects, r.renames) : r.state.effects;
            const left = Object.keys(closed).length || effects !== r.state.effects ? { ...r.state, effects, outbox: { ...r.state.outbox, ...closed } } : r.state;
            const due = r.nextDueAt ?? (def === this.#builtins.resume ? undefined : this.#wake(state, left, newDuties, at));
            // (a resume, and an opening step, which is part of one, say AT_ONCE to `resume`, which knows the caller's time)
            const wake = due === AT_ONCE && def !== this.#builtins.resume && def.still !== true ? at : due;
            const extra = { ...(wake !== undefined ? { nextDueAt: wake } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) };
            if (!def.human && r.state === state && !r.renames?.length && (at === state.lastWhen || def.still === true) && !drafts.length && !eventDrafts.length && !newDuties.length && !emit.length) {
                return { ok: true, outbound: [...release], events: [], ...extra, state };
            }
            const seq = inc(state.commitSeq);
            const events = eventsOf(eventDrafts, seq, 0, def.human ? actId : undefined);
            const outbound = drafts.map((o) => ({ digest: o.digest, envelope: o.envelope, type: o.type, threadId: o.threadId, recipient: o.recipient, attempt: 1 }));
            const outbox = { ...r.state.outbox, ...closed };
            for (const [i, o] of outbound.entries()) {
                if (Object.hasOwn(outbox, o.digest))
                    throw new Error(`engine: outbound ${o.digest} is already in the outbox`);
                const life = drafts[i].expiresAt;
                if (life !== undefined && (!Number.isSafeInteger(life) || life <= at))
                    throw new Error(`engine: outbound ${o.digest} expires at ${life}, not after ${at}`);
                outbox[o.digest] = {
                    type: o.type, threadId: o.threadId, recipient: o.recipient, envelope: o.envelope, attempt: 1,
                    history: [{ status: 'submitted', at, attempt: 1 }], nextAttemptAt: dueAt(at, this.#policy.backoff(1)),
                    ...(life !== undefined ? { expiresAt: life } : {}),
                };
            }
            const duties = { ...r.state.duties };
            for (const d of newDuties) {
                if (Object.hasOwn(duties, d.id))
                    throw new Error(`engine: duty ${d.id} already exists`);
                duties[d.id] = d;
            }
            const acts = def.human
                ? { ...r.state.acts, [actId]: { actId: actId, inputHash: inputHash, commitSeq: seq, outboundDigests: outbound.map((o) => o.digest), events: events, at } }
                : r.state.acts;
            const next = { ...r.state, effects, commitSeq: seq, lastWhen: at, outbox, duties, acts };
            const candidate = this.#persistence.admit(state, next); // validates; an invalid next state is a programming error
            // the timer for the documents this commit issues: each one's first
            // retry or its send deadline, whichever comes first, beside the duty
            // work the module's state opened
            let full = wake;
            if (r.nextDueAt === undefined && def !== this.#builtins.resume) {
                const soon = (t) => { if (t !== undefined && t !== null)
                    full = full === undefined ? t : Math.min(full, t); };
                // each document's first retry or its send deadline, whichever comes first
                for (const o of outbound) {
                    soon(outbox[o.digest].nextAttemptAt);
                    soon(notAfterOf(outbox[o.digest], this.#policy.horizonMs));
                }
            }
            // (a tick and a resume ask that of what they left when they end; an opening step is part of a resume)
            const owed = def !== this.#builtins.resume && def !== this.#builtins.tick && def.still !== true && this.#madeOver(state, next, at, full);
            if (this.#check) {
                const d = (r.detail ?? {});
                const pick = (k) => (d[k] !== undefined ? { [k]: d[k] } : {});
                this.#check(state, next, op.kind === 'receive' ? { kind: 'receive', ...pick('disposition'), ...pick('digest'), ...pick('type'), ...pick('ref'), ...pick('rkid') }
                    : op.kind === 'resume' ? { kind: 'resume', fulfilled: d.fulfilled ?? [] }
                        : op.kind === 'act' ? { ...op, events, ...(r.detail !== undefined ? { detail: r.detail } : {}) } : op);
            }
            const res = await this.#write(version, candidate, { commitSeq: seq, events, ...(def.human ? { actId } : {}) }, gate);
            if (!res.ok)
                continue;
            // the commit landed, in this branch and no other: a gated act starts its POST here, before anything is
            // awaited and before any listener runs
            const after = gate?.send ? { after: gate.send.committed() } : {};
            const tick = this.#tickAt(owed, at, at);
            if (tick !== undefined)
                full = full === undefined ? tick : Math.min(full, tick);
            const fullExtra = { ...(full !== undefined ? { nextDueAt: full } : {}), ...(r.detail !== undefined ? { detail: r.detail } : {}) };
            // 4 — release
            this.#announce(seq, events);
            return { ok: true, outbound: [...emit, ...release, ...outbound], events, ...fullExtra, ...after, state: next };
        }
        throw new InfraError('commit-conflict', `no commit after ${this.#policy.commitAttempts} attempts`);
    }
    /** What a transition changes in what a module derives (HolderModule.changed), as events beside its own. */
    #derived(before, after) {
        if (after.own === before.own && after.contacts === before.contacts && after.relationships === before.relationships && after.outbox === before.outbox)
            return [];
        return this.#changed.flatMap((f) => f(before, after));
    }
    /** Whether an act, a receipt or a report made something over at once: of a contact removed, or in the row of a piece
     *  that a tick had set aside. Not asked where the operation names its own time anyway (`due`). */
    #madeOver(before, after, at, due, ask = (st) => this.#tickOwed(st, at)) {
        if (due !== undefined && due <= at)
            return false;
        const owed = ask(after);
        return owed !== false && ask(before) !== false ? false : owed;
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
     * results as reports were taken. One report refused alone throws, as `report` does.
     */
    async #runReports(reports, when) {
        let taken = reports.length;
        for (let attempt = 1; attempt <= this.#policy.commitAttempts; attempt++) {
            const { state, version } = await this.#read();
            const at = Math.max(when, state.lastWhen);
            const seq = inc(state.commitSeq);
            /** `met`, `left`: the states around a step that changed something */
            const steps = [];
            const all = [];
            /** the state the next report meets */
            let cur = state;
            let candidate = null;
            /** what the step before asked of the state it left */
            let was = asked();
            const past = overtaken(state, reports, taken);
            let changes = 0;
            for (let i = 0; i < taken; i++) {
                const report = reports[i];
                const r = this.#builtins.report.apply(cur, report, at);
                if (isRefusal(r)) {
                    steps.push({ ok: false, code: r.code });
                    continue;
                }
                if (past.has(i)) {
                    steps.push({ events: [] });
                    continue;
                }
                const drafts = [...(r.events ?? []), ...this.#derived(cur, r.state)];
                const is = asked();
                const wake = this.#wake(cur, r.state, [], at, was, is);
                const due = wake === AT_ONCE ? at : wake;
                // (a report that changes nothing commits a raised time, as every operation does)
                if (r.state === cur && at === cur.lastWhen && !drafts.length) {
                    steps.push({ events: [], due });
                    continue;
                }
                const next = { ...r.state, commitSeq: seq, lastWhen: at };
                const after = { ...next, commitSeq: state.commitSeq };
                // validates; an invalid next state is a programming error or a report that is none
                const last = i === taken - 1;
                const met = last ? cur : steppedTo(cur, after).state;
                if (last)
                    candidate = this.#persistence.admit(state, next);
                if (this.#check)
                    this.#check(cur, next, { kind: 'report', status: report.status });
                changes++;
                const events = eventsOf(drafts, seq, all.length);
                all.push(...events);
                steps.push({ events, due, met: cur, left: last ? after : met });
                // the next step starts from the same facts: `met` is `r.state` in canonical order, where its time was not raised
                was = r.state !== cur && cur.lastWhen === at ? is : asked();
                cur = last ? after : met;
            }
            if (cur !== state) {
                const written = { ...cur, commitSeq: seq };
                // (the last report changed nothing: what stands is an earlier one's)
                candidate ??= this.#persistence.admit(state, written);
                if (this.#check && changes > 1)
                    this.#check(state, written, { kind: 'report' });
                try {
                    const res = await this.#write(version, candidate, { commitSeq: seq, events: freezeDeep(all) });
                    if (!res.ok)
                        continue;
                }
                catch (e) {
                    if (!(e instanceof OverCapacity) || taken === 1)
                        throw e;
                    taken = Math.ceil(taken / 2);
                    attempt--;
                    continue;
                }
            }
            // Whether a tick has something to do now is asked once a batch, of the state the commit left. Only where it has
            // is the report looked for that made it so, which names the time as it would have alone. (A state is asked of as a
            // commit leaves it, with that commit's number)
            const asks = new Map();
            const owed = (st) => {
                let is = asks.get(st);
                if (is === undefined)
                    asks.set(st, is = this.#tickOwed(st === state ? st : { ...st, commitSeq: seq }, at));
                return is;
            };
            const over = cur !== state && !steps.every((s) => isRefusal(s) || s.left === undefined || (s.due !== undefined && s.due <= at)) && owed(cur) !== false;
            const results = steps.map((s) => {
                if (isRefusal(s))
                    return s;
                const tick = over && s.met && s.left ? this.#tickAt(this.#madeOver(s.met, s.left, at, s.due, owed), at, at) : undefined;
                const due = tick === undefined ? s.due : Math.min(s.due ?? Infinity, tick);
                return { ok: true, outbound: [], events: s.events, ...(due !== undefined ? { nextDueAt: due } : {}) };
            });
            if (cur !== state)
                this.#announce(seq, all);
            return results;
        }
        throw new InfraError('commit-conflict', `no commit after ${this.#policy.commitAttempts} attempts`);
    }
    /** The work an operation opened or unblocked: its duty work (#dutyWake),
     *  or AT_ONCE where a sweep's pending keys gained one. */
    /** Every time at which tick's expiry and retention change `state`: the
     *  engine's own and the modules' `deadlines` (the timer contract). */
    #expiries(state) {
        const retention = this.#policy.retentionMs;
        const out = [];
        for (const p of Object.values(state.prompts))
            if (p.expiresAt !== undefined)
                out.push(p.expiresAt);
        for (const e of Object.values(state.effects))
            out.push(e.expiresAt);
        for (const a of Object.values(state.acts)) {
            const end = actEnd(state, a, retention);
            if (end !== Infinity)
                out.push(end);
        }
        for (const it of Object.values(state.outbox)) {
            const t = triasOf(it);
            if ((t === 'delivered' || t === 'failed') && it.history.length)
                out.push(it.history[it.history.length - 1].at + retention);
        }
        for (const k of Object.values(state.addresses.keys))
            out.push(k.lastShown + retention);
        for (const f of this.#deadlines)
            for (const t of f(state))
                out.push(t);
        return out.filter((t) => Number.isSafeInteger(t));
    }
    /** The earliest of these deadlines after `when`, among those `only` admits. */
    #nextExpiry(expiries, when, only = () => true) {
        let next;
        for (const t of expiries)
            if (t > when && only(t) && (next === undefined || t < next))
                next = t;
        return next;
    }
    /** `was`, `is`: what has been asked of `before` and of `after` at this time, read and filled in here */
    #wake(before, after, added, when, was = asked(), is = asked()) {
        const d0 = this.#dutyWake(before, after, added, when);
        // a deadline the commit introduced (a prompt opened, an act started, …)
        const had = before === after ? null : new Set(was.expiries ??= this.#expiries(before));
        const x = had === null ? undefined : this.#nextExpiry(is.expiries ??= this.#expiries(after), when, (t) => !had.has(t));
        const d = d0 === undefined ? x : x === undefined ? d0 : Math.min(d0, x);
        if (d === AT_ONCE || before === after)
            return d;
        // a piece a resume set aside whose rows this commit changed may fit now (one of a tick: #tickOwed)
        const capacity = this.#persistence.capacity;
        if (capacity && this.#resumes.size) {
            const had = was.rows ??= rowsIn(before), has = is.rows ??= rowsIn(after);
            for (const a of this.#resumes.values())
                if (moved(a, had, has, capacity))
                    return AT_ONCE;
        }
        const pending = (sw, state, of) => {
            let keys = of.pending.get(sw);
            if (keys === undefined)
                of.pending.set(sw, keys = sw.pending(state, when));
            return keys;
        };
        for (const sw of this.#sweeps.values()) {
            // a sweep whose declared inputs are untouched (by reference) cannot have new pending keys
            if (sw.reads && sw.reads.every((k) => before[k] === after[k]))
                continue;
            const had = new Set(pending(sw, before, was));
            if (pending(sw, after, is).some((k) => !had.has(k)))
                return AT_ONCE;
        }
        return d;
    }
    /** The duty work an operation opened or unblocked: over the duties that
     *  are new, changed, or runnable now but not before, AT_ONCE where one
     *  is runnable now, else the earliest future dueAt; undefined where none. */
    #dutyWake(before, after, added, when) {
        let wake;
        for (const d of [...Object.values(after.duties), ...added]) {
            const h = this.#duties.get(d.kind);
            if (!h || d.v !== h.v)
                continue;
            const prev = Object.hasOwn(before.duties, d.id) ? before.duties[d.id] : undefined;
            const runnable = dutyRunnable(d, h, after, when);
            if (prev !== undefined && jcs(prev) === jcs(d) && (!runnable || dutyRunnable(prev, h, before, when)))
                continue;
            const t = runnable ? AT_ONCE : dutyDue(d) > when ? dutyDue(d) : undefined;
            if (t !== undefined)
                wake = wake === undefined ? t : Math.min(wake, t);
        }
        return wake;
    }
    /** The failure handlers of the items `digests` (each just turned
     *  failed), in order, on `state`; their duties folded into the state. */
    #failed(state, digests, when) {
        let cur = state;
        const events = [];
        for (const digest of digests) {
            const h = this.#failures.get(cur.outbox[digest].type);
            if (!h)
                continue;
            const r = h(cur, digest, when, { backoff: this.#policy.backoff });
            if (r.state.effects !== cur.effects)
                throw new Error(`engine: the failure handler of ${cur.outbox[digest].type} wrote the effect cache`);
            if (r.outbound?.length)
                throw new Error(`engine: the failure handler of ${cur.outbox[digest].type} issued documents; it opens duties`);
            cur = r.state;
            events.push(...(r.events ?? []));
            if (r.duties?.length) {
                const duties = { ...cur.duties };
                for (const d of r.duties)
                    if (!Object.hasOwn(duties, d.id))
                        duties[d.id] = d;
                cur = { ...cur, duties };
            }
        }
        return { state: cur, events };
    }
    /** The give-up of the outbox items named (a replay found them due, see
     *  #run): as resume's, the failed step, the status event, the failure
     *  handlers in the same transaction; items no longer due are left alone. */
    #giveUpDef() {
        const giveUp = (it, when) => this.#giveUp(it, when);
        const failed = (st, digests, when) => this.#failed(st, digests, when);
        return {
            human: false,
            apply(state, _p, digests, when) {
                const outbox = { ...state.outbox };
                const events = [];
                const gave = [];
                for (const d of digests) {
                    const it = state.outbox[d];
                    const t = triasOf(it);
                    if (t === 'delivered' || t === 'failed')
                        continue;
                    const why = giveUp(it, when);
                    if (!why)
                        continue;
                    const { nextAttemptAt: _, ...rest } = it;
                    outbox[d] = { ...rest, history: [...rest.history, { status: 'failed', at: when, reason: why }] };
                    events.push({ type: 'delivery.status', digest: d, threadId: it.threadId, status: 'failed' });
                    gave.push(d);
                }
                if (!gave.length)
                    return { state: state };
                const f = failed({ ...state, outbox }, gave, when);
                return { state: f.state, events: [...events, ...f.events] };
            },
        };
    }
    /** Why a non-terminal outbox item is given up at `when`, or null: its
     *  sender lifetime, where it ends no later than the horizon
     *  (failed(task-expired), Delivery 6110), else the horizon
     *  (failed(expired-by-adapter-policy)). A held item is never given up
     *  (Delivery RLTP-DEL-6140, 6110): only an acknowledgement or a validated
     *  terminal refusal ends it. */
    #giveUp(it, when) {
        if (heldOf(it))
            return null;
        const first = it.history.length ? it.history[0].at : when;
        const expiry = Math.min(first + this.#policy.horizonMs, Number.MAX_SAFE_INTEGER);
        const life = it.expiresAt;
        if (life !== undefined && when >= life && life <= expiry)
            return 'task-expired';
        return when >= expiry ? 'expired-by-adapter-policy' : null;
    }
    #itemOf(state, digest) {
        if (!Object.hasOwn(state.outbox, digest))
            throw new Error(`engine: journaled outbound ${digest} is missing from the outbox`);
        return state.outbox[digest];
    }
    #outboundOf(state, digest) {
        const it = this.#itemOf(state, digest);
        // the one place a journaled document is handed out again: never an adopted one
        if (it.adopted === true)
            throw new Error(`engine: ${digest} is adopted and is never handed out`);
        return structuredClone({ digest, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt: it.attempt });
    }
    // ── built-ins ────────────────────────────────────────────────────────
    #tickDef() {
        const expired = (st, w, room) => this.#expired(st, w, room);
        const budget = this.#tickBudget, capacity = this.#persistence.capacity, aside = this.#ticks;
        return {
            human: false,
            // cut where one commit carries only so much (tick-room.ts); else this is one piece of any size
            apply(state, _p, round, when) {
                const room = new ResumeRoom(round.budget ?? budget, capacity, state, when, aside);
                round.at = when;
                round.room = room;
                const next = expired(state, when, room), events = oversized(aside, room);
                return { state: next, ...(events.length ? { events } : {}) }; // unchanged: the engine still commits a raised lastWhen
            },
        };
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
    #tickOwed(state, when) {
        try {
            const room = new ResumeRoom(ONE_PIECE, this.#persistence.capacity, state, when, this.#ticks);
            return differ(state, this.#expired(state, when, room)) || room.aside.length > 0;
        }
        catch {
            return 'fails';
        }
    }
    /**
     * The time an operation names for `owed`: `soon` where a tick has something to do. Not again and again where that
     * fails: once the question failed, `soon` is said one time, for the tick to say what is wrong; and once a tick failed,
     * by which nothing changed, not at all. Until ASIDE_AGAIN after that the end of this day is named. A tick that
     * completes ends the day only where a tick began it: the question may fail where the tick does not, and the host
     * would come back for ever.
     */
    #tickAt(owed, when, soon) {
        if (owed === false)
            return undefined;
        if (this.#failing !== undefined && when < this.#failing.until)
            return this.#failing.until;
        this.#failing = owed === 'fails' ? { until: dueAt(when, ASIDE_AGAIN), tick: false } : undefined;
        return soon;
    }
    /** The state a tick makes of `state` within `room`; the same object where nothing is over. */
    #expired(state, when, room) {
        const retention = this.#policy.retentionMs;
        // effects leave with their acks (Delivery 4.2); prompts at expiry
        const effects = leaving(state.effects, ['effects'], 'effect', (x) => x.expiresAt <= when, room);
        const prompts = leaving(state.prompts, ['prompts'], 'prompt', (x) => x.expiresAt !== undefined && x.expiresAt <= when, room);
        // the act journal after the retention, each act with the documents no other one names: all of them are
        // terminal and past theirs by then (actEnd)
        /** by document, the acts kept that name it: a kept journal entry answers with it (replay needs the item) */
        const naming = new Map();
        for (const a of Object.values(state.acts))
            for (const d of a.outboundDigests)
                naming.set(d, (naming.get(d) ?? 0) + 1);
        const past = (it) => {
            const t = triasOf(it);
            return (t === 'delivered' || t === 'failed') && (it.history.length ? it.history[it.history.length - 1].at : 0) + retention <= when;
        };
        const items = new Set();
        const acts = leaving(state.acts, ['acts'], 'act', (x) => actEnd(state, x, retention) <= when, room, (x) => {
            const own = [...new Set(x.outboundDigests)].filter((d) => naming.get(d) === 1 && Object.hasOwn(state.outbox, d) && past(state.outbox[d]));
            return {
                rows: own.map((d) => [['outbox', d], state.outbox[d], undefined]),
                gone: () => { for (const d of x.outboundDigests)
                    naming.set(d, naming.get(d) - 1); for (const d of own)
                    items.add(d); },
            };
        });
        // the other terminal documents, the retention after their last step
        const outbox = leaving(without(state.outbox, items), ['outbox'], 'item', (it, digest) => past(it) && !naming.get(digest), room);
        let next = effects !== state.effects || prompts !== state.prompts || acts !== state.acts || outbox !== state.outbox ? { ...state, effects, prompts, acts, outbox } : state;
        // the modules' own retention, on what the engine's left
        for (const { name, retain } of this.#retain) {
            const held = next, after = room.through(expiry('retain', name), held, () => retain(held, when, room));
            if (after.effects !== next.effects)
                throw new Error('engine: a module\'s retain wrote the effect cache');
            next = after;
        }
        // addresses (Delivery §5), on what the retention left, so a key whose
        // last claim left in this tick leaves with it: a key not shown for the
        // retention, and the own rkid of no live tuple, becomes a tombstone —
        // its id alone, kept forever; tombstones never shrink
        const held = next;
        const live = new Set();
        for (const r of Object.values(held.relationships))
            for (const t of r.tuples)
                if (!t.deactivated)
                    live.add(t.rkid);
        // and the rkids a module still needs (a deactivated prior whose continuity flow is open)
        // (at this tick's time: a claim that ends now ends in this tick)
        for (const k of this.#keepKeys)
            for (const rkid of k(held, when))
                live.add(rkid);
        const over = Object.entries(held.addresses.keys).filter(([rkid, k]) => k.lastShown + retention <= when && !live.has(rkid)).map(([rkid]) => rkid);
        /** `cur` without the keys `rkids`, in one commit with their tombstones and with what the modules hold of them */
        const fallen = (cur, rkids) => {
            const tombstones = [...cur.addresses.tombstones];
            const fell = [];
            for (const rkid of rkids) {
                // a member key (group/…) is an identity context, not a delivery
                // address of Delivery §5: it leaves without a tombstone, so the same
                // derivation can serve the same group again (a re-invitation)
                if (!cur.addresses.keys[rkid].label.startsWith('group/') && !tombstones.includes(rkid)) {
                    tombstones.push(rkid);
                    fell.push(rkid);
                }
            }
            let out = { ...cur, addresses: { keys: without(cur.addresses.keys, new Set(rkids)), tombstones } };
            // what a module holds about a tuple whose key just became a tombstone leaves with it, in this commit
            if (fell.length) {
                const given = Object.freeze([...fell]);
                // neither is the hook's to write. Both are frozen, so a write in place fails; the state handed to a
                // hook is frozen, so a member of it cannot be set; and what a hook returns is held against the two
                // the tick made, not against what the hook was handed
                const addresses = freezeDeep(out.addresses), effects = freezeDeep(out.effects);
                for (const r of this.#released) {
                    const after = r(Object.freeze(out), given, when);
                    if (after.addresses !== addresses || after.effects !== effects)
                        throw new Error('engine: a module\'s released wrote the addresses or the effect cache');
                    out = after;
                }
            }
            return out;
        };
        // where nothing bounds the commit the keys fall together, and the hooks run once
        if (!room.bounded) {
            if (over.length)
                next = fallen(next, over);
        }
        else {
            for (const rkid of over) {
                const piece = expiry('key', rkid, keyed(next, rkid));
                if (!room.begin(piece))
                    continue;
                const after = fallen(next, [rkid]);
                if (room.take(piece, room.changed(next, after)))
                    next = after;
            }
        }
        // last, what may wait
        for (const { name, discard } of this.#discard) {
            const held = next, after = room.through(expiry('discard', name), held, () => discard(held, when, room));
            if (after.addresses !== held.addresses || after.effects !== held.effects)
                throw new Error('engine: a module\'s discard wrote the addresses or the effect cache');
            next = after;
        }
        return next;
    }
    /** The duties a resume plans to run, in fixed order (dueAt, then id),
     *  and the registered kinds met at an unknown version. Each planned
     *  duty is checked again against the current state right before its
     *  handler runs (#resumeDef). */
    #dutyPlan(state, when) {
        const order = Object.values(state.duties).sort((a, b) => (dutyDue(a) - dutyDue(b)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        const run = [];
        const unsupported = [];
        for (const duty of order) {
            const h = this.#duties.get(duty.kind);
            if (!h)
                continue; // a kind no module here registers: kept, silent
            if (duty.v !== h.v) {
                unsupported.push(duty);
                continue;
            }
            if (dutyRunnable(duty, h, state, when))
                run.push({ duty, h });
        }
        return { run, unsupported };
    }
    #resumeDef() {
        const expiryAfter = (st, w) => this.#nextExpiry(this.#expiries(st), w);
        const policy = () => this.#policy;
        const plan = (state, when) => this.#dutyPlan(state, when);
        const handlers = () => this.#duties;
        const sweeps = () => this.#sweeps;
        const failed = (st, digests, when) => this.#failed(st, digests, when);
        const ownRetries = () => this.#ownRetries;
        const giveUp = (it, when) => this.#giveUp(it, when);
        const budget = this.#budget, capacity = this.#persistence.capacity, aside = this.#resumes;
        return {
            human: false,
            // The whole transition is formed here, piece by piece: each duty and each sweep is prepared against the
            // snapshot and applied right after, because how much a piece changes is known only then, and that says
            // whether another one is begun (resume-room.ts). It is the transition of exactly this snapshot: a
            // preparation sees the snapshot alone, no handler's apply waits, and the commit is CAS on its version.
            async prepare(ctx, round, version) {
                const state = ctx.snapshot, when = ctx.when;
                const p = policy();
                const room = new ResumeRoom(round.budget ?? budget, capacity, state, when, aside);
                round.at = when;
                round.room = room;
                const bound = (value) => Object.freeze({ value, version, commitSeq: state.commitSeq });
                let outbox = { ...state.outbox };
                // the state so far: the snapshot itself until something changes, then over the one working copy of the outbox
                let cur = state;
                const emit = [];
                const events = [];
                /** the events of the failure handlers, after the statuses of all the items given up */
                const afterwards = [];
                let nextDueAt;
                const due = (t) => { nextDueAt = nextDueAt === undefined ? t : Math.min(nextDueAt, t); };
                // 1 — the outbox, by due time, then digest
                const order = Object.keys(state.outbox).sort((a, b) => ((state.outbox[a].nextAttemptAt ?? 0) - (state.outbox[b].nextAttemptAt ?? 0)) || (a < b ? -1 : a > b ? 1 : 0));
                for (const digest of order) {
                    const it = state.outbox[digest];
                    const trias = triasOf(it);
                    if (trias === 'delivered' || trias === 'failed')
                        continue;
                    // the horizon applies to every non-terminal item except one accepted
                    // with held: true (6140); for such an item neither the horizon nor a
                    // sender lifetime ends it. For any other, a sender lifetime the type
                    // declares ends it earlier, as failed(task-expired), never handed out
                    // again (Delivery 6110, 6115)
                    const why = giveUp(it, when);
                    if (why) {
                        const piece = { work: 'document', ref: digest, ...toward(cur, [it.recipient.contactId]) };
                        if (!room.begin(piece))
                            continue;
                        const { nextAttemptAt: _, ...rest } = it;
                        const over = { ...rest, history: [...it.history, { status: 'failed', at: when, reason: why }] };
                        outbox[digest] = over;
                        const before = cur === state ? { ...state, outbox } : cur;
                        // with its failure handler, in one transaction and one piece
                        const f = failed(before, [digest], when);
                        if (!room.take(piece, [[['outbox', digest], it, over], ...room.changed(before, f.state)])) {
                            outbox[digest] = it;
                            continue;
                        }
                        cur = f.state;
                        if (cur.outbox !== outbox)
                            cur = { ...cur, outbox: (outbox = { ...cur.outbox }) };
                        events.push({ type: 'delivery.status', digest, threadId: it.threadId, status: 'failed' });
                        afterwards.push(...f.events);
                        continue;
                    }
                    const first = it.history.length ? it.history[0].at : when;
                    const expiry = Math.min(first + p.horizonMs, Number.MAX_SAFE_INTEGER);
                    // a held item has no expiry (Delivery RLTP-DEL-6140)
                    if (!heldOf(it))
                        due(it.expiresAt !== undefined ? Math.min(it.expiresAt, expiry) : expiry);
                    // never re-emitted: an accepted item (the service has it) and one the
                    // adapter holds (awaiting-transport, until it reports again)
                    if (trias === 'accepted' || it.history[it.history.length - 1]?.status === 'awaiting-transport')
                        continue;
                    // nor an adopted one, ever: another device handed it out (state.ts)
                    if (it.adopted === true)
                        continue;
                    // a type its module re-issues itself is never reproduced (Trust 6710)
                    if (ownRetries().has(it.type))
                        continue;
                    if (it.nextAttemptAt !== undefined && it.nextAttemptAt > when) {
                        due(it.nextAttemptAt);
                        continue;
                    }
                    const piece = { work: 'document', ref: digest, ...toward(cur, [it.recipient.contactId]) };
                    if (!room.begin(piece))
                        continue;
                    const attempt = it.attempt + 1;
                    const nextAttemptAt = dueAt(when, p.backoff(attempt));
                    const again = { ...it, attempt, nextAttemptAt, history: [...it.history, { status: 'submitted', at: when, attempt }] };
                    if (!room.take(piece, [[['outbox', digest], it, again]]))
                        continue;
                    outbox[digest] = again;
                    if (cur === state)
                        cur = { ...state, outbox };
                    emit.push(structuredClone({ digest, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt }));
                    due(nextAttemptAt);
                }
                // 2 — duties, in the plan's order, each on the state the one before
                // left and checked against it right before its handler: still there
                // at the handler's version, due, its awaited head still holding. A
                // prepared duty whose data changed since its preparation is deferred
                // to the next resume, which prepares it afresh (due at once)
                const { run, unsupported } = plan(state, when);
                /** the place of the duty.unsupported events, told at the end */
                const unsupportedAt = events.length;
                events.push(...afterwards);
                const drafts = [];
                const renames = [];
                // the duties whose handler returned Applied (invariants.ts: fulfilment)
                const fulfilled = [];
                // ran and stayed (not-due, refused): id → its record as it ran
                const kept = new Map();
                // larger than one commit carries: tried again in its own time
                const laid = new Set();
                /** the rows a transition from `before` to `after` changes, its documents among them */
                const rowsOf = (before, after, r) => [
                    ...room.changed(before, after),
                    ...(r.outbound ?? []).map((o) => [['outbox', o.digest], undefined, o]),
                    // (the renames of a transition are followed in the stored acks at the commit, #run)
                    ...(r.renames?.length ? room.changed(after, { ...after, effects: renameAcks(after.effects, r.renames) }) : []),
                ];
                for (const { duty, h } of run) {
                    if (room.full)
                        break; // the final pass names what is runnable still
                    if (room.stands({ work: 'duty', ref: duty.id })) {
                        laid.add(duty.id);
                        continue;
                    }
                    const value = h.prepare ? await h.prepare(ctx, duty, room) : undefined;
                    if (!Object.hasOwn(cur.duties, duty.id))
                        continue; // fulfilled or dropped meanwhile
                    const now = cur.duties[duty.id];
                    // another kind or version since the plan: the next resume dispatches it
                    if (now.kind !== duty.kind || now.id !== duty.id || now.v !== h.v || !dutyRunnable(now, h, cur, when))
                        continue; // the final pass sets its timer
                    if (h.prepare && jcs(now) !== jcs(duty))
                        continue; // prepared on other data
                    const r = h.apply(cur, now, Object.freeze({ prepared: bound(value), backoff: p.backoff }), when);
                    if (r === 'not-due' || isRefusal(r)) {
                        kept.set(duty.id, jcs(now));
                        continue;
                    }
                    // fulfilled: the duty leaves; what its handler opened is folded into
                    // the state at once (an id already open is kept), so the duties
                    // after it see it — their drop rules and their dedupe included
                    const left = { ...r.state.duties };
                    delete left[duty.id];
                    for (const d of r.duties ?? [])
                        if (!Object.hasOwn(left, d.id))
                            left[d.id] = d;
                    const next = { ...r.state, duties: left };
                    // toward the contact it names, or whom its documents go to
                    const to = 'contactId' in duty && typeof duty.contactId === 'string' ? [duty.contactId] : (r.outbound ?? []).map((o) => o.recipient.contactId);
                    if (!room.take({ work: 'duty', ref: duty.id, ...toward(cur, to) }, rowsOf(cur, next, r))) {
                        // left for the next resume; else set aside (also where what the duty counted has filled the room)
                        if (room.left)
                            break;
                        laid.add(duty.id);
                        continue;
                    }
                    cur = next;
                    fulfilled.push(duty.id);
                    drafts.push(...(r.outbound ?? []));
                    events.push(...(r.events ?? []));
                    renames.push(...(r.renames ?? []));
                }
                // 2b — the sweeps, on the state the duties left; a prepared piece
                // whose inputs moved is skipped and due again at once
                for (const [name, sw] of sweeps()) {
                    const before = cur;
                    const r = sw.apply(cur, bound(await sw.prepare(ctx, room)), when, room);
                    if (r.state.effects !== cur.effects)
                        throw new Error(`engine: the sweep ${name} wrote the effect cache`);
                    cur = r.state;
                    if (r.duties?.length) {
                        const all = { ...cur.duties };
                        for (const d of r.duties)
                            if (!Object.hasOwn(all, d.id))
                                all[d.id] = d;
                        cur = { ...cur, duties: all };
                    }
                    room.count(rowsOf(before, cur, r));
                    drafts.push(...(r.outbound ?? []));
                    events.push(...(r.events ?? []));
                    if (r.deferred)
                        due(AT_ONCE);
                }
                // work a sweep owes now but did not prepare: a divergence the outbox
                // step (a give-up at the horizon) or a duty of this resume created —
                // due at once, prepared by the next resume
                if (cur !== state) {
                    for (const sw of sweeps().values()) {
                        const had = new Set(sw.pending(state, when));
                        if (sw.pending(cur, when).some((k) => !had.has(k))) {
                            due(AT_ONCE);
                            break;
                        }
                    }
                }
                // the timer from the final duty set, new duties included: a future
                // dueAt, or `when` for work runnable now that did not run (deferred,
                // newly created, newly unblocked); a duty that ran and stayed
                // (not-due, refused) sets none while its record is unchanged since
                // its run — changed by a later duty, it counts like any other
                for (const d of Object.values(cur.duties)) {
                    const h = handlers().get(d.kind);
                    if (!h || d.v !== h.v || kept.get(d.id) === jcs(d) || laid.has(d.id))
                        continue;
                    if (dutyDue(d) > when)
                        due(dutyDue(d));
                    // runnable and not done, among them every one behind the duty a full room ended the loop at: left, unless
                    // it stands set aside
                    else if (dutyRunnable(d, h, cur, when) && !room.stands({ work: 'duty', ref: d.id }))
                        room.left = true;
                }
                // the duties' new documents enter the outbox in #run, due at backoff(1)
                if (drafts.length)
                    due(dueAt(when, p.backoff(1)));
                // 3 — acks still unsent (a restart between the receive commit and the
                // send, or no report yet): re-offered byte-identical on the retry
                // policy, by effect digest; at the horizon marked sent by it. The
                // cache is copied at the first assignment, and an assignment always
                // changes its entry (sent turns true; attempt grows, a positive safe
                // integer by the codec), so the copy is the change: held and future
                // acks alone leave the cache untouched, at no cost in its size
                const release = [];
                let effects = null;
                for (const d of Object.keys(cur.effects).sort()) {
                    const a = cur.effects[d].ack;
                    if (!a || a.sent)
                        continue;
                    const expiry = Math.min(a.at + p.horizonMs, Number.MAX_SAFE_INTEGER);
                    const piece = { work: 'ack', ref: d, ...toward(cur, [a.recipient.contactId]) };
                    if (when >= expiry) {
                        if (!room.begin(piece))
                            continue;
                        const { nextAttemptAt: _, held: _h, ...rest } = a;
                        const ended = { ...cur.effects[d], ack: { ...rest, sent: true, sentBy: 'horizon' } };
                        if (room.take(piece, [[['effects', d], cur.effects[d], ended]]))
                            (effects ??= { ...cur.effects })[d] = ended;
                        continue;
                    }
                    due(expiry);
                    // held: the adapter has it (awaiting-transport); pendingTransport offers it
                    if (a.held !== undefined)
                        continue;
                    if (a.nextAttemptAt !== undefined && a.nextAttemptAt > when) {
                        due(a.nextAttemptAt);
                        continue;
                    }
                    if (!room.begin(piece))
                        continue;
                    const attempt = a.attempt + 1;
                    const nextAttemptAt = dueAt(when, p.backoff(attempt));
                    const again = { ...cur.effects[d], ack: { ...a, attempt, nextAttemptAt } };
                    if (!room.take(piece, [[['effects', d], cur.effects[d], again]]))
                        continue;
                    (effects ??= { ...cur.effects })[d] = again;
                    release.push(ackOutbound(a, attempt, a.via));
                    due(nextAttemptAt);
                }
                if (effects)
                    cur = { ...cur, effects };
                // what was left for want of room is due at once, whoever left it; what stands set aside, in its own time
                // (against the state as the commit leaves it, the renames followed in the acks: #run)
                if (room.left || room.overtaken(renames.length ? { ...cur, effects: renameAcks(cur.effects, renames) } : cur))
                    due(AT_ONCE);
                if (room.again !== undefined)
                    due(room.again);
                // a piece is announced when it is set aside, not while it stands so: here, or by the resume after the one whose commit was refused for it
                events.push(...oversized(aside, room));
                // announced once for all the resumes one amount of work takes: by the one that leaves nothing for want of
                // room
                if (!(room.full && nextDueAt === AT_ONCE))
                    events.splice(unsupportedAt, 0, ...unsupported.map((d) => ({ type: 'duty.unsupported', dutyId: d.id, kind: d.kind, v: d.v })));
                // the expiry work tick does (the timer contract, the header)
                const ex = expiryAfter(cur, when);
                if (ex !== undefined)
                    due(ex);
                return {
                    state: cur, emit, events, outbound: drafts, release, detail: { fulfilled },
                    ...(renames.length ? { renames } : {}),
                    ...(nextDueAt !== undefined ? { nextDueAt } : {}),
                };
            },
            apply: (_state, prepared) => prepared.value,
        };
    }
    /** an answer's hand-over began: it is no longer due (handOver) */
    #answeredDef() {
        return {
            human: false,
            apply(state, _p, input) {
                const eff = ackEffects(state).get(input.digest);
                if (eff === undefined)
                    return { state: state };
                const a = state.effects[eff].ack;
                // the one answer under this number: its hand-over began, it is due no longer; the others stay
                if (a.due === undefined || !a.due.some((d) => d.n === input.n))
                    return { state: state };
                const { due: _d, ...rest } = a;
                const left = a.due.filter((d) => d.n !== input.n);
                return { state: { ...state, effects: { ...state.effects, [eff]: { ...state.effects[eff], ack: left.length ? { ...rest, due: left } : rest } } } };
            },
        };
    }
    /** the one rule for what a report changes, for `report` and `reportBatch` (#runReports) */
    #reportDef() {
        const failed = (st, digests, when) => this.#failed(st, digests, when);
        return {
            apply(state, report, when) {
                if (!Object.hasOwn(state.outbox, report.digest)) {
                    // an ack (outbox-less, no trias; Delivery RLTP-DEL-6330): sent once
                    // a service took it or the adapter gave it up; awaiting-transport
                    // records that the adapter holds it and ends nothing
                    const eff = ackEffects(state).get(report.digest);
                    if (eff === undefined)
                        return { ok: false, code: 'unknown-digest' };
                    const e = state.effects[eff];
                    const a = e.ack;
                    // a report about the hand-over of a duplicate's answer says nothing of the acknowledgement's own
                    // retries, which may be on another line and may not have begun. It ends that one answer where it is
                    // still due (handed out by `receive` and sent by the app itself; through a transport entry its
                    // hand-over ended it already): taken by a service or failed, it is due no longer; held, it stays
                    if (report.resend !== undefined) {
                        const n = report.resend;
                        switch (report.status) {
                            case 'awaiting-transport': return { state: state };
                            case 'accepted':
                            case 'delivered':
                            case 'failed': break;
                        }
                        if (a.due === undefined || !a.due.some((d) => d.n === n))
                            return { state: state };
                        const { due: _d, ...kept } = a;
                        const left = a.due.filter((d) => d.n !== n);
                        return { state: { ...state, effects: { ...state.effects, [eff]: { ...e, ack: left.length ? { ...kept, due: left } : kept } } } };
                    }
                    if (a.sent)
                        return { state: state };
                    const { nextAttemptAt: _, held: _h, ...rest } = a;
                    let ack;
                    switch (report.status) {
                        case 'awaiting-transport':
                            if (a.held === report.reason)
                                return { state: state };
                            ack = { ...rest, held: report.reason };
                            break;
                        case 'accepted':
                        case 'delivered':
                            ack = { ...rest, sent: true, sentBy: 'accepted' };
                            break;
                        case 'failed':
                            ack = { ...rest, sent: true, sentBy: 'failed' };
                            break;
                    }
                    return { state: { ...state, effects: { ...state.effects, [eff]: { ...e, ack } } } };
                }
                const it = state.outbox[report.digest];
                // an adopted document was never handed to this holder's transport: a
                // report of it is of nothing this holder gave out
                if (it.adopted === true)
                    return { ok: false, code: 'unknown-digest' };
                const trias = triasOf(it);
                const had = (s) => it.history.some((x) => x.status === s);
                const same = { state: state };
                let step;
                switch (report.status) {
                    case 'awaiting-transport': {
                        const last = it.history[it.history.length - 1];
                        if (trias !== 'submitted')
                            return same; // no step back before the trias
                        if (last?.status === 'awaiting-transport' && last.reason === report.reason)
                            return same;
                        step = { status: 'awaiting-transport', at: when, reason: report.reason };
                        break;
                    }
                    case 'accepted':
                        if (report.held === true) {
                            // a validated next step (Delivery RLTP-DEL-6140): from any
                            // non-terminal state, once; a terminal item stays as it is
                            if (trias === 'delivered' || trias === 'failed' || heldOf(it))
                                return same;
                            step = { status: 'accepted', at: when, held: true };
                            break;
                        }
                        if (had('accepted') || trias !== 'submitted')
                            return same;
                        step = { status: 'accepted', at: when };
                        break;
                    case 'delivered': {
                        // lateness is the holder's own history: delivered after failed
                        // (its own give-up or the adapter's) is late, whatever the flag says
                        const m = markDelivered(state, report.digest, when);
                        return m.event ? { state: { ...state, outbox: m.outbox }, events: [m.event] } : same;
                    }
                    case 'failed':
                        if (had('failed') || trias === 'delivered')
                            return same;
                        step = report.reason === 'rejected-by-receiver'
                            ? { status: 'failed', at: when, reason: report.reason, code: report.code }
                            : { status: 'failed', at: when, reason: report.reason };
                        break;
                }
                const base = step.status === 'awaiting-transport' ? it : (({ nextAttemptAt: _, ...rest }) => rest)(it);
                // where the document waits is one step, the adapter's last word: another reason takes the place of the one
                // before, so that an adapter that goes to and fro, or reports made again, let no history grow
                const said = step.status === 'awaiting-transport' ? it.history.slice(0, it.history.findLastIndex((x) => x.status !== 'awaiting-transport') + 1) : it.history;
                const outbox = { ...state.outbox, [report.digest]: { ...base, history: [...said, step] } };
                const events = step.status === 'awaiting-transport' ? [] : [{
                        type: 'delivery.status', digest: report.digest, threadId: it.threadId, status: step.status,
                        ...(step.status === 'accepted' && step.held === true ? { held: true } : {}),
                    }];
                if (step.status === 'failed') {
                    const f = failed({ ...state, outbox }, [report.digest], when);
                    return { state: f.state, events: [...events, ...f.events] };
                }
                return { state: { ...state, outbox }, events };
            },
        };
    }
    #receiveDef() {
        const tasks = () => this.#tasks;
        const acks = () => this.#acks;
        const acceptedHooks = () => this.#accepted;
        const aliveHooks = () => this.#alive;
        const heeds = () => this.#heeds;
        const policy = () => this.#policy;
        const elsewhere = () => this.#elsewhere;
        return {
            human: false,
            prepare: (ctx, input) => prepareReceive(ctx, input.env, tasks(), elsewhere() ? (s, ref) => elsewhere().admits(s, ref) : null, (s) => heeds().some((f) => f(s))),
            apply(state, prepared, input, when) {
                const plan = prepared.value;
                const via = input.via;
                const cached = (ack) => ({ ack, expiresAt: Math.min(when + policy().retentionMs, Number.MAX_SAFE_INTEGER) });
                switch (plan.kind) {
                    case 'failed': {
                        if (plan.alive === undefined)
                            return { halt: true, detail: plan.result };
                        // refused, and a sign of life: what the modules write of it commits beside the refusal
                        let next = state;
                        for (const hook of aliveHooks()) {
                            next = hook(next, plan.alive, when);
                            // a refusal takes nothing of the document: what a sign of life may write is the recognition
                            // register, the duty that follows from it, and the mark on the arrival tuple, nothing else
                            if (!sameBut(next, state, ['recognition', 'duties', 'relationships']))
                                throw new Error('engine: an alive hook wrote more than the register, the duties and the relationships');
                        }
                        return next === state ? { halt: true, detail: plan.result } : { state: next, detail: plan.result };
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
                        const a = state.effects[plan.digest].ack;
                        if (!a)
                            return { state: state, release: [], detail: { disposition: 'duplicate-known', digest: plan.digest } };
                        const due = a.due ?? [];
                        const has = due.find((d) => sameLine(d.via, via));
                        if (has === undefined) {
                            // as many lines as the holder keeps an answer for at once: a duplicate on a further one is turned
                            // away for now, with no acknowledgement handed out, so that whoever fetched it keeps it and brings
                            // it again; taken as known it would be answered from nowhere the holder remembers
                            if (due.length >= ANSWERS_DUE_MAX)
                                return { halt: true, detail: { disposition: 'failed', reason: 'rate-limited', stage: 9, digest: plan.digest } };
                            const n = (a.answers ?? 0) + 1;
                            const ack = { ...a, answers: n, due: [...due, { n, ...(via !== undefined ? { via } : {}) }] };
                            return { state: { ...state, effects: { ...state.effects, [plan.digest]: { ...state.effects[plan.digest], ack } } }, release: [ackOutbound(a, a.attempt + 1, via, n)], detail: { disposition: 'duplicate-known', digest: plan.digest } };
                        }
                        return { state: state, release: [ackOutbound(a, a.attempt + 1, via, has.n)], detail: { disposition: 'duplicate-known', digest: plan.digest } };
                    }
                    case 'ack': {
                        if (plan.elsewhere !== undefined || !Object.hasOwn(state.outbox, plan.ref)) {
                            // a document sent elsewhere (receive.ts): the module keeps the acknowledgement in
                            // this commit, with the cache entry and the accepted hooks, or nothing completes
                            const keeper = elsewhere();
                            if (plan.elsewhere === undefined || keeper === null || Object.hasOwn(state.outbox, plan.ref))
                                throw new Error('engine: the acknowledgement was judged against a state that is not this one');
                            const kept = keeper.keep(state, {
                                ref: plan.ref, threadId: plan.arrival.threadId, rkid: plan.arrival.rkid, issuer: plan.doc.issuer, keyAgreement: plan.elsewhere.keyAgreement,
                            }, when);
                            // it cannot be kept: no effect, no cache entry; the carrier keeps it (as a document beyond a bound, RLTP-DEL-5820)
                            if (kept === 'full')
                                return { halt: true, detail: { disposition: 'failed', reason: 'rate-limited', stage: 9, digest: plan.digest } };
                            let next = kept.state;
                            if (next.effects !== state.effects || next.outbox !== state.outbox)
                                throw new Error('engine: keeping an acknowledgement wrote the effect cache or the outbox');
                            const took = kept.state !== state;
                            for (const hook of acceptedHooks()) {
                                next = hook(next, plan.doc, plan.arrival, took);
                                if (next.effects !== state.effects)
                                    throw new Error('engine: an accepted hook wrote the effect cache');
                            }
                            return { state: { ...next, effects: { ...next.effects, [plan.digest]: cached(null) } }, detail: { disposition: 'unique', digest: plan.digest, type: ACK_TYPE, ref: plan.ref } };
                        }
                        // terminal: the sender-status update and its cache entry, no ack;
                        // the issuing module's ack handler runs in the same transaction
                        const m = markDelivered(state, plan.ref, when);
                        let next = { ...state, outbox: m.outbox };
                        const events = m.event ? [m.event] : [];
                        const h = acks().get(state.outbox[plan.ref].type);
                        if (h) {
                            const r = h(next, plan.ref, when);
                            if (r.state.effects !== next.effects)
                                throw new Error(`engine: the ack handler of ${state.outbox[plan.ref].type} wrote the effect cache`);
                            next = r.state;
                            events.push(...(r.events ?? []));
                        }
                        // a verified ack is an accepted document of its issuer too: the
                        // modules' accepted hooks, in the same transaction
                        const took = m.event !== null || next.outbox !== m.outbox || !sameBut(next, state, ['outbox']);
                        for (const hook of acceptedHooks()) {
                            next = hook(next, plan.doc, plan.arrival, took);
                            if (next.effects !== state.effects)
                                throw new Error('engine: an accepted hook wrote the effect cache');
                        }
                        return {
                            state: { ...next, effects: { ...next.effects, [plan.digest]: cached(null) } },
                            events,
                            detail: { disposition: 'unique', digest: plan.digest, type: ACK_TYPE, ref: plan.ref },
                        };
                    }
                    case 'task': {
                        const h = tasks().get(plan.type);
                        const r = h.apply(state, handlerPrepared(prepared, plan.value), plan.doc, plan.arrival);
                        if (isTaskRefusal(r)) {
                            const failedDetail = { disposition: 'failed', reason: r.reason, stage: 9, digest: plan.digest, ...(r.ref !== undefined ? { ref: r.ref } : {}) };
                            if (!r.latch)
                                return { halt: true, detail: failedDetail };
                            // the Encounter latch exception (receive.ts): only the latch commits
                            checkLatch(state, r.latch, when);
                            return { state: r.latch, detail: failedDetail };
                        }
                        if (isTaskDiscarded(r)) {
                            // a resource-limit discard: its state commits; no cache entry, no ack
                            if (r.state.effects !== state.effects)
                                throw new Error(`engine: the handler of ${plan.type} wrote the effect cache`);
                            return { state: r.state, detail: { disposition: 'discarded', digest: plan.digest, type: plan.type, reason: r.reason, ...(r.ref !== undefined ? { ref: r.ref } : {}) } };
                        }
                        if (r.state.effects !== state.effects)
                            throw new Error(`engine: the handler of ${plan.type} wrote the effect cache; the core writes it`);
                        // the modules' accepted hooks, in the same transaction
                        let after = r.state;
                        const took = r.state !== state;
                        for (const hook of acceptedHooks()) {
                            after = hook(after, plan.doc, plan.arrival, took);
                            if (after.effects !== state.effects)
                                throw new Error('engine: an accepted hook wrote the effect cache');
                        }
                        return {
                            state: { ...after, effects: { ...state.effects, [plan.digest]: cached({ ...plan.ack, at: when, attempt: 1, nextAttemptAt: dueAt(when, policy().backoff(1)), sent: false, ...(via !== undefined ? { via } : {}) }) } },
                            ...(r.outbound ? { outbound: r.outbound } : {}),
                            ...(r.events ? { events: r.events } : {}),
                            ...(r.duties ? { duties: r.duties } : {}),
                            ...(r.renames ? { renames: r.renames } : {}),
                            release: [ackOutbound(plan.ack, 1, via)],
                            detail: { disposition: 'unique', digest: plan.digest, type: plan.type, rkid: plan.arrival.rkid },
                        };
                    }
                }
            },
        };
    }
    // ── public surface ───────────────────────────────────────────────────
    act(command, input, when, opts = {}) {
        let def;
        let bound;
        let hash;
        let actId;
        try {
            def = this.#commands.get(command);
            if (!def)
                throw new Error(BUILTIN.includes(command) ? `${command} is built in: call engine.${command}()` : `unknown command ${command}`);
            checkWhen(when);
            // read once: what is checked here is what the journal is asked for
            const given = opts.actId;
            if (typeof given === 'string' && given.startsWith(GATED_PREFIX))
                return Promise.resolve({ ok: false, code: 'actid-reserved' });
            actId = def.human ? given : undefined;
            if (def.human && (typeof actId !== 'string' || actId === ''))
                return Promise.resolve({ ok: false, code: 'actid-missing' });
            // bound here, synchronously: later changes by the caller reach nothing
            bound = bindInput(input);
            if (def.human) {
                hash = digestOf(this.#crypto.subtle, { command, input: bound });
                hash.catch(() => undefined); // awaited in the queue; no unhandled rejection meanwhile
            }
        }
        catch (e) {
            return Promise.reject(e);
        }
        const d = def;
        return this.#enqueue(async () => {
            return actResult(await this.#run(d, { kind: 'act', command }, bound, when, actId, hash === undefined ? undefined : await hash));
        });
    }
    gated(name, input, carry, key) {
        const gate = this.#gate;
        let def;
        let bound;
        let hash;
        let called;
        try {
            if (!gate)
                throw new Error('this engine has no gate');
            if (typeof name !== 'string' || !Object.hasOwn(gate.defs, name))
                throw new Error(`unknown gated act ${String(name)}`);
            def = gate.defs[name];
            if (typeof key !== 'string' || key === '')
                return Promise.resolve({ ok: false, code: 'actid-missing' });
            // a closed engine answers `closed` and asks nothing of its ports: the clock may be shut down with the app
            if (this.#closed)
                return Promise.reject(closedError());
            called = this.#now();
            // bound here, synchronously: later changes by the caller reach nothing
            bound = bindInput(input);
            // marked as a gated act's, so that the journal tells it from an act of the app
            hash = digestOf(this.#crypto.subtle, { command: name, input: bound }).then((h) => GATED_PREFIX + h);
            hash.catch(() => undefined); // awaited in the queue; no unhandled rejection meanwhile
        }
        catch (e) {
            return Promise.reject(e);
        }
        const actId = GATED_PREFIX + key;
        // the clock as last read, beside the holder's time (which never runs back): a window has two ends, and a
        // clock set back must not open the lower one
        let clock = called;
        // the latest time this call has decided at, over all its attempts: a conflict starts a new attempt of the
        // same call, which reads and prepares anew but never decides at an earlier time than one before it did
        let decided = called;
        // what the attempt that is running would start once its commit has landed; set anew by every apply
        const nothing = () => ({ state: 'not-sent', why: 'nothing-to-send' });
        let start = nothing;
        const internal = {
            human: true,
            ...(def.prepare ? { prepare: (ctx, i) => def.prepare(ctx, i, carry) } : {}),
            apply: (state, prepared, i, at) => {
                start = nothing;
                decided = at;
                const r = def.apply(state, prepared, i, carry, at);
                // `apply` is the def's function: the engine is asked whether it is open before its answer is looked at,
                // so a closed engine answers `closed` whatever the def returned
                open();
                if (isRefusal(r)) {
                    // the type has no latch; a def written in JavaScript may still hand one over
                    if (r.latch)
                        throw new Error(`engine: the gated act ${name} refused with a latch`);
                    return r;
                }
                // the transition goes on to the commit path as the def returned it, not as a copy: a copy would lose what
                // it carries on its prototype. Of the gate's own it is read for `post` alone, once
                const post = r.post;
                // a condition of time of the act itself, read once and bound to the transition it came on: asked like a
                // post's, at the holder's time and at the clock as read after the preparation
                const own = r.holds;
                if (own !== undefined) {
                    if (typeof own !== 'function')
                        throw new Error(`engine: the gated act ${name} names a holds that is no function`);
                    const mine = own.bind(r);
                    const inside = mine(at) === true && mine(clock) === true;
                    open();
                    if (!inside)
                        return { ok: false, code: 'outside-window' };
                }
                if (post === undefined)
                    return r;
                if (post === null || typeof post !== 'object')
                    throw new Error(`engine: the gated act ${name} names a post that is no object`);
                // each part is read once, here: what is checked is what is sent
                const p = post;
                const url = p.url, body = p.body, maxBytes = p.maxBytes, holds = p.holds;
                if (typeof url !== 'string' || typeof body !== 'string' || !Number.isSafeInteger(maxBytes) || maxBytes < 0 || typeof holds !== 'function') {
                    throw new Error(`engine: the gated act ${name} names a post without url, body, maxBytes and holds`);
                }
                // bound to the post it came on, as the def wrote it
                const window = holds.bind(post);
                // the window at the time of the decision, at the holder's time and at the clock as read after the
                // preparation, both: an answer whose request is outside it commits nothing
                // the window is the post's function: once it has answered, the engine is asked again, before the answer
                // counts
                const inside = window(at) === true && window(clock) === true;
                open();
                if (!inside)
                    return { ok: false, code: 'outside-window' };
                start = () => this.#startPost(gate, { url, body, maxBytes: maxBytes, holds: window });
                return r;
            },
        };
        // closed while the act was running: it ends `closed` before its decision and commits nothing (it could not
        // send any more). A closed engine does not ask the clock; and the clock is a function of the app, so the
        // engine is asked again once it has answered: whatever it did, close() included, is done by then
        const open = () => { if (this.#closed)
            throw closedError(); };
        const run = { open, send: { fresh: () => { open(); clock = this.#now(); open(); return Math.max(clock, decided); }, committed: () => start() } };
        return this.#enqueue(async () => {
            // an object around the result: the answer to the POST is awaited outside the queue
            return { r: await this.#run(internal, { kind: 'act', command: name }, bound, called, actId, await hash, run) };
        }).then(async ({ r }) => {
            if (isHalt(r))
                throw new Error('engine: a gated act does not halt');
            if (!r.ok)
                return r;
            const base = { ok: true, replayed: r.replayed === true, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) };
            if (r.replayed === true)
                return { ...base, sent: { state: 'unknown' } };
            const begun = r.after;
            if (begun.state !== 'begun')
                return { ...base, sent: begun };
            let reply;
            try {
                reply = await begun.reply;
            }
            catch {
                reply = { error: 'unreachable' };
            }
            return { ...base, sent: { state: 'started', reply } };
        });
    }
    /** The gate's clock: a time in non-negative integer milliseconds, or a throw (the caller's port). */
    #now() {
        const t = this.#gate.now();
        checkWhen(t);
        return t;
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
    #startPost(gate, post) {
        // closed during the commit: said so, and the clock is not asked
        if (this.#closed)
            return { state: 'not-sent', why: 'closed' };
        let now;
        try {
            now = this.#now();
        }
        catch {
            return { state: 'not-sent', why: 'clock' };
        }
        let holds = false;
        try {
            holds = post.holds(now) === true;
        }
        catch {
            holds = false;
        }
        if (!holds)
            return { state: 'not-sent', why: this.#closed ? 'closed' : 'window' };
        if (this.#closed)
            return { state: 'not-sent', why: 'closed' };
        try {
            return { state: 'begun', reply: Promise.resolve(gate.transport.post(post.url, post.body, { maxBytes: post.maxBytes })) };
        }
        catch {
            return { state: 'unknown' };
        }
    }
    tick(when) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        return this.#enqueue(async () => {
            const { r, room, at } = await this.#within(this.#builtins.tick, { kind: 'tick' }, this.#ticks, when);
            if (this.#failing?.tick)
                this.#failing = undefined;
            // what was left for want of room is over already, and so is what this tick made possible: a piece it set aside
            // whose row a later one changed. Due at once, and here the call ends, so in the caller's time (as in resume).
            // What else stands set aside is due in its own. Where the question fails no tick is called for at once, this one
            // has just run whole; but what it left is owed all the same
            const owed = this.#tickOwed(r.state, at);
            if (owed === 'fails')
                this.#tickAt(owed, at, when);
            const due = owed === true || (owed === 'fails' && room.left) ? when
                : Math.min(room.again ?? Infinity, r.nextDueAt ?? Infinity, owed === 'fails' ? this.#failing.until : Infinity);
            return actResult(due === Infinity ? r : { ...r, nextDueAt: due });
        });
    }
    resume(when) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        // fail closed: a resume that throws anywhere — the settling of an
        // earlier commit included — leaves nothing to go out until one completes
        return this.#enqueue(async () => {
            this.#resumed = false;
            // what the modules settle first (HolderModule.opening), each in its own commit
            const before = [];
            let due;
            for (const [name, def] of this.#openings) {
                const again = this.#mayWait.get(name);
                let o;
                try {
                    o = await this.#run(def, { kind: 'act', command: name }, undefined, when);
                }
                catch (e) {
                    if (!(e instanceof OverCapacity) || again === undefined)
                        throw e;
                    due = Math.min(due ?? Infinity, dueAt(when, again));
                    continue;
                }
                if (isHalt(o) || !o.ok)
                    throw new Error(`engine: the opening step ${name} does not refuse`);
                before.push(...o.events);
                if (o.nextDueAt !== undefined)
                    due = due === undefined ? o.nextDueAt : Math.min(due, o.nextDueAt);
            }
            const { r, at } = await this.#within(this.#builtins.resume, { kind: 'resume' }, this.#resumes, when);
            this.#resumed = true;
            let nextDueAt = r.nextDueAt === undefined ? due : due === undefined ? r.nextDueAt : Math.min(r.nextDueAt, due);
            // "at once" is said in the caller's time: with a clock behind the last commit's, the engine's own time lies
            // ahead of it, and the caller would wait for it
            if (nextDueAt === AT_ONCE)
                nextDueAt = when;
            // something is over that no tick let go: its time passed while the holder was closed or its host did not tick, or
            // a piece set aside may go now. A time for the app's timer, which calls tick and then resume; not this time, at
            // which it calls resume alone until that names a later one
            const tick = this.#tickAt(this.#tickOwed(r.state, at), at, dueAt(when, TICK_AFTER));
            if (tick !== undefined)
                nextDueAt = Math.min(nextDueAt ?? Infinity, tick);
            return { outbound: r.outbound, events: before.length ? freezeDeep([...before, ...r.events]) : r.events, ...(nextDueAt !== undefined ? { nextDueAt } : {}) };
        }).catch((e) => { this.#resumed = false; throw e; });
    }
    /**
     * The one commit of a resume or a tick. The room only estimates: where the store refuses the commit as larger than
     * it carries, nothing of it stands, and the round is formed again with a sixteenth of what the refused one held, and
     * so on down to one piece. A piece refused alone is set aside, and the round goes on without it; each turn takes less
     * or sets another one aside, so the turns end. The next round starts with the whole budget again: most often one
     * piece was the reason, and where the store carries less than it says each round finds its size in a few turns.
     */
    async #within(def, op, aside, when) {
        const refusedNow = new Set();
        // a tick that failed, and not for a store that did not answer, which the next try may find well (#tickAt)
        const stopped = (e, at) => {
            if (op.kind === 'tick' && (!(e instanceof InfraError) || e instanceof OverCapacity))
                this.#failing = { until: dueAt(at, ASIDE_AGAIN), tick: true };
            return e;
        };
        let budget;
        for (;;) {
            const round = { ...(budget ? { budget } : {}), at: when };
            let r;
            try {
                r = await this.#run(def, op, round, when);
            }
            catch (e) {
                if (!(e instanceof OverCapacity) || round.room === undefined)
                    throw stopped(e, round.at);
                const { taken, bytes, rows } = round.room;
                if (taken.size > 1 && budget !== ONE_PIECE) {
                    // (of the last budget where that was less: a large piece can fill more than any budget)
                    const less = { bytes: Math.min(bytes, budget?.bytes ?? Infinity) / 16, rows: Math.min(rows, budget?.rows ?? Infinity) / 16 };
                    budget = less.bytes > 1 && less.rows > 1 ? less : ONE_PIECE;
                    continue;
                }
                // (two only where a hook asked for one and changed more without asking: that is the last)
                const refused = [...taken].at(-1);
                // no piece in it, or one that was set aside and formed all the same: nothing smaller can be tried
                if (refused === undefined || refusedNow.has(refused[0]))
                    throw stopped(e, round.at);
                refusedNow.add(refused[0]);
                aside.set(refused[0], { ...refused[1], told: aside.get(refused[0])?.told ?? false });
                continue;
            }
            if (isHalt(r) || !r.ok)
                throw new Error(`engine: ${op.kind} does not refuse`);
            const room = round.room;
            for (const k of room.taken.keys())
                aside.delete(k);
            // one whose time came and that no round asked for any more is owed no longer
            if (!room.left)
                for (const [k, a] of aside)
                    if (round.at >= a.again && !room.asked.has(k))
                        aside.delete(k);
            for (const a of aside.values())
                a.told = true;
            for (const a of room.aside)
                aside.set(pieceKey(a.piece), { ...a, told: true });
            return { r, at: round.at, room };
        }
    }
    report(report, when) {
        let bound;
        try {
            checkWhen(when);
            bound = reportInput(report);
        }
        catch (e) {
            return Promise.reject(e);
        }
        return this.#enqueue(async () => (await this.#runReports([bound], when))[0]);
    }
    reportBatch(reports, when) {
        let bound;
        try {
            checkWhen(when);
            if (!Array.isArray(reports))
                throw new TypeError('reportBatch takes an array of reports');
            bound = Array.from({ length: Math.min(reports.length, REPORT_BATCH_MAX) }, (_, i) => reportInput(reports[i]));
        }
        catch (e) {
            return Promise.reject(e);
        }
        return this.#enqueue(async () => {
            const results = await this.#runReports(bound, when);
            return { taken: results.length, results };
        });
    }
    receive(env, when, opts) {
        // (the line is read here, once, into a value of its own: what the caller does to its object later reaches nothing)
        let via;
        try {
            checkWhen(when);
            via = viaOf(opts);
        }
        catch (e) {
            return Promise.reject(e);
        }
        // bound at the call like any input; what is not JSON is no envelope
        let env0;
        try {
            env0 = bindInput(env);
        }
        catch {
            env0 = null;
        }
        const bound = Object.freeze({ env: env0, via });
        return this.#enqueue(async () => {
            const r = await this.#run(this.#builtins.receive, { kind: 'receive' }, bound, when);
            if (isHalt(r))
                return r.detail;
            if (!r.ok)
                throw new Error('engine: receive does not refuse');
            // a latch committed, or a sign of life beside a refusal: the refusal, and the time to come back where the commit set one
            if (r.detail?.disposition === 'failed')
                return { ...r.detail, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) };
            const d = r.detail;
            if (d.disposition === 'discarded')
                return { disposition: 'discarded', digest: d.digest, type: d.type, reason: d.reason, ...(d.ref !== undefined ? { ref: d.ref } : {}) };
            return d.disposition === 'unique'
                ? { disposition: 'unique', digest: d.digest, type: d.type, outbound: r.outbound, events: r.events, ...(r.nextDueAt !== undefined ? { nextDueAt: r.nextDueAt } : {}) }
                : { disposition: 'duplicate-known', digest: d.digest, outbound: r.outbound };
        });
    }
    subscribe(listener) {
        if (typeof listener !== 'function')
            throw new TypeError('listener must be a function');
        this.#listeners.add(listener);
        return () => { this.#listeners.delete(listener); };
    }
    snapshot() {
        return this.#enqueue(async () => {
            const { state } = await this.#read();
            return Object.freeze({ state, commitSeq: state.commitSeq });
        });
    }
    replay(actId, when) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        if (typeof actId !== 'string' || actId === '')
            return Promise.resolve(Object.freeze({ ok: false, code: 'actid-missing' }));
        return this.#enqueue(async () => {
            const { state } = await this.#read();
            if (!Object.hasOwn(state.acts, actId))
                return Object.freeze({ ok: false, code: 'unknown-act' });
            const rec = state.acts[actId];
            // as a repeat of the act would see them at max(when, lastWhen), without
            // the give-up it would commit first: a pure read
            const at = Math.max(when, state.lastWhen);
            const outbound = rec.outboundDigests.map((digest) => {
                const it = Object.hasOwn(state.outbox, digest) ? state.outbox[digest] : undefined;
                const t = it ? triasOf(it) : undefined;
                return { digest, live: it !== undefined && t !== 'delivered' && t !== 'failed' && this.#giveUp(it, at) === null };
            });
            return freezeDeep({ ok: true, result: { actId: rec.actId, commitSeq: rec.commitSeq, at: rec.at, events: structuredClone(rec.events), outbound } });
        });
    }
    pendingTransport(when) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        return this.#enqueue(async () => {
            if (!this.#resumed)
                return Object.freeze({ ok: false, code: 'not-resumed' });
            const { state } = await this.#read();
            // the holder's time never runs back: an earlier `when` reads at lastWhen
            const at = Math.max(when, state.lastWhen);
            const entries = transportEntries(state, at, this.#policy.horizonMs).filter((e) => !this.#withheld(state, e)).map((e) => {
                const f = freezeDeep(e);
                this.#issued.add(f);
                return f;
            });
            const answerable = answerableEntries(state, at, (it) => this.#giveUp(it, at) === null).map((e) => freezeDeep(e));
            return Object.freeze({ ok: true, commitSeq: state.commitSeq, at, entries: Object.freeze(entries), answerable: Object.freeze(answerable) });
        });
    }
    mayHandOver(entry, when) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        if (this.#closed || entry === null || typeof entry !== 'object' || !this.#issued.has(entry))
            return Promise.resolve(false);
        return this.#enqueue(() => this.#mayGo(entry, when)).catch((e) => {
            if (e instanceof InfraError && e.code === 'closed')
                return false;
            throw e;
        });
    }
    handOver(entry, when, start) {
        try {
            checkWhen(when);
        }
        catch (e) {
            return Promise.reject(e);
        }
        if (typeof start !== 'function')
            return Promise.reject(new TypeError('handOver needs a start function'));
        if (this.#closed || entry === null || typeof entry !== 'object' || !this.#issued.has(entry))
            return Promise.resolve(false);
        return this.#enqueue(async () => {
            if (!this.#resumed)
                return false;
            const { state } = await this.#read();
            // no await from here to start(): close() and every other operation
            // of this engine come before the check or after the start
            if (!this.#passes(state, entry, when))
                return false;
            if (start() !== true)
                return false;
            // an answer's hand-over has begun: it is no longer due (a later
            // duplicate grants the next); a commit that fails leaves it due, and
            // it may go out once more — the receiver absorbs it
            if (entry.resend !== undefined) {
                try {
                    await this.#run(this.#answeredDef(), { kind: 'report', status: 'answered' }, { digest: entry.digest, n: entry.resend }, Math.max(when, state.lastWhen));
                }
                catch { /* stays due */ }
            }
            return true;
        }).catch((e) => {
            if (e instanceof InfraError && e.code === 'closed')
                return false;
            throw e;
        });
    }
    /** the gate's check, inside the queue: open, resumed, still pending in
     *  the store as issued, before its deadline */
    async #mayGo(entry, when) {
        if (!this.#resumed)
            return false;
        const { state } = await this.#read();
        return this.#passes(state, entry, when);
    }
    /** synchronous: open, resumed, the entry pending in `state` as issued,
     *  before its deadline at max(when, lastWhen) */
    #passes(state, entry, when) {
        if (this.#closed || !this.#resumed || this.#withheld(state, entry))
            return false;
        const now = transportEntryOf(state, entry.kind, entry.digest, Math.max(when, state.lastWhen), this.#policy.horizonMs, entry.resend);
        return now !== null && now.resend === entry.resend && jcs(now.envelope) === jcs(entry.envelope);
    }
    /** a module withholds the outbox document of this entry on this state (HolderModule.withholds) */
    #withheld(state, entry) {
        if (entry.kind !== 'document' || !Object.hasOwn(state.outbox, entry.digest))
            return false;
        const it = state.outbox[entry.digest];
        return this.#withholds.some((f) => f(state, it));
    }
    close() {
        this.#closed = true;
        return this.#chain.then(() => undefined, () => undefined);
    }
    get closed() { return this.#closed; }
    get crypto() { return this.#crypto; }
}
/** When the journal entry of an act may leave (tick): the retention after
 *  its commit and after the last step of each of its documents that is
 *  terminal — the act's result stays as long as the completion of its
 *  documents does; Infinity while one of them is not terminal yet (its
 *  give-up makes it terminal, and the deadline follows then). */
const actEnd = (state, a, retention) => {
    let end = a.at;
    for (const d of a.outboundDigests) {
        if (!Object.hasOwn(state.outbox, d))
            continue;
        const it = state.outbox[d];
        const t = triasOf(it);
        if (t !== 'delivered' && t !== 'failed')
            return Infinity;
        if (it.history.length)
            end = Math.max(end, it.history[it.history.length - 1].at);
    }
    return end + retention;
};
/** The send deadline of an outbox item: the horizon from its first
 *  submission, or the sender lifetime its type declared if that is
 *  earlier (#giveUp's two bounds as one instant). */
const notAfterOf = (it, horizonMs) => {
    // a held item ends at no instant (Delivery RLTP-DEL-6140)
    if (!it.history.length || heldOf(it))
        return null;
    const expiry = Math.min(it.history[0].at + horizonMs, Number.MAX_SAFE_INTEGER);
    return it.expiresAt !== undefined ? Math.min(it.expiresAt, expiry) : expiry;
};
/** ackEffects of a committed state, kept while the state is: a frozen state never changes (the engine's
 *  snapshots are deep-frozen), and a commit makes a new one, so nothing is kept across commits. */
const ackEffectsKept = new WeakMap();
/** The effect that answers for each ack digest: the first effect, in the
 *  enumeration order of `state.effects`, whose ack has it (the engine makes
 *  no two acks of one digest: an ack names the document it acknowledges,
 *  and the effect is kept under that document's digest). The one rule for
 *  the transport set, the gate, a report of an ack and the answered step.
 *  One pass, once per frozen state: the reads on one committed state (a
 *  pendingTransport and the gate for each of its entries) share it. */
function ackEffects(state) {
    // the state's own freeze only: Object.isFrozen of a map of thousands of entries reads every one
    const frozen = Object.isFrozen(state);
    const kept = frozen ? ackEffectsKept.get(state) : undefined;
    if (kept)
        return kept;
    const of = new Map();
    for (const d of Object.keys(state.effects)) {
        const a = state.effects[d].ack;
        if (a !== null && !of.has(a.digest))
            of.set(a.digest, d);
    }
    if (frozen)
        ackEffectsKept.set(state, of);
    return of;
}
/** The transport entry of one pending document or ack at `when`, or null:
 *  terminal, accepted, sent, past its deadline, or absent (RLTP-DEL-6135:
 *  absent means stop). `acks`: ackEffects of `state`, when the caller
 *  looks up many. */
function transportEntryOf(state, kind, digest, when, horizonMs, resend, acks) {
    if (kind === 'document') {
        if (!Object.hasOwn(state.outbox, digest))
            return null;
        const it = state.outbox[digest];
        // an adopted document is nothing this holder keeps for transport
        if (it.adopted === true)
            return null;
        const trias = triasOf(it);
        if (trias !== 'submitted')
            return null;
        const notAfter = notAfterOf(it, horizonMs);
        if (notAfter === null || when >= notAfter)
            return null;
        const last = it.history[it.history.length - 1];
        return structuredClone({
            digest, kind, envelope: outboxEnvelope(digest, it), type: it.type, threadId: it.threadId, recipient: it.recipient, attempt: it.attempt, since: it.history[0].at, notAfter,
            ...(last.status === 'awaiting-transport' ? { held: last.reason } : it.nextAttemptAt !== undefined ? { nextAttemptAt: it.nextAttemptAt } : {}),
        });
    }
    const d = (acks ?? ackEffects(state)).get(digest);
    if (d === undefined)
        return null;
    const a = state.effects[d].ack;
    if (resend !== undefined) {
        // a duplicate's answer: its own hand-over, apart from the retries and
        // whatever state they are in, while due and the effect keeps the ack (6335)
        const owed = a.due?.find((x) => x.n === resend);
        if (owed === undefined || when >= state.effects[d].expiresAt)
            return null;
        return structuredClone({
            digest, kind, envelope: a.envelope, type: ACK_TYPE, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at,
            notAfter: state.effects[d].expiresAt, resend, ...(owed.via !== undefined ? { via: owed.via } : {}),
        });
    }
    const notAfter = Math.min(a.at + horizonMs, Number.MAX_SAFE_INTEGER);
    if (a.sent || when >= notAfter)
        return null;
    return structuredClone({
        digest, kind, envelope: a.envelope, type: ACK_TYPE, threadId: a.threadId, recipient: a.recipient, attempt: a.attempt, since: a.at, notAfter,
        ...(a.held !== undefined ? { held: a.held } : a.nextAttemptAt !== undefined ? { nextAttemptAt: a.nextAttemptAt } : {}),
        ...(a.via !== undefined ? { via: a.via } : {}),
    });
}
/** Everything the holder keeps for transport at `when`: the outbox items
 *  by due time, then digest, then the unsent acks by effect digest. */
/** The accepted documents not yet terminal and not due to be given up, in
 *  digest order (Delivery RLTP-DEL-6150): for binding answers only. */
function answerableEntries(state, _when, live) {
    const out = [];
    for (const d of Object.keys(state.outbox).sort()) {
        const it = state.outbox[d];
        if (it.adopted === true || triasOf(it) !== 'accepted' || !live(it))
            continue;
        out.push(structuredClone({ digest: d, kind: 'document', envelope: outboxEnvelope(d, it), recipient: it.recipient, since: it.history[0].at, held: heldOf(it) }));
    }
    return out;
}
function transportEntries(state, when, horizonMs) {
    const out = [];
    const order = Object.keys(state.outbox).sort((a, b) => ((state.outbox[a].nextAttemptAt ?? 0) - (state.outbox[b].nextAttemptAt ?? 0)) || (a < b ? -1 : a > b ? 1 : 0));
    for (const d of order) {
        const e = transportEntryOf(state, 'document', d, when, horizonMs);
        if (e)
            out.push(e);
    }
    // the effect of each ack digest, found once: a lookup per ack, not a scan of all effects
    const acks = ackEffects(state);
    for (const d of Object.keys(state.effects).sort()) {
        const a = state.effects[d].ack;
        if (a === null)
            continue;
        const e = transportEntryOf(state, 'ack', a.digest, when, horizonMs, undefined, acks);
        if (e)
            out.push(e);
    }
    // the duplicates' answers due, each its own entry beside the retries
    for (const d of Object.keys(state.effects).sort()) {
        const a = state.effects[d].ack;
        if (a === null || a.due === undefined)
            continue;
        for (const owed of a.due) {
            const e = transportEntryOf(state, 'ack', a.digest, when, horizonMs, owed.n, acks);
            if (e)
                out.push(e);
        }
    }
    return out;
}
/**
 * Build an engine over the ports and modules: resolves and probes
 * WebCrypto, freezes the registries (duplicate command names, task URIs
 * or duty kinds throw), and initialises an empty store with the empty
 * state at the current codec.
 */
export async function createEngine(ports, modules, opts = {}) {
    // the port choice, once, before anything waits: exactly `store`. A record store is no port of a holder
    // (a holder over one is opened through `./rows`, rows.ts)
    if (ports === null || typeof ports !== 'object')
        throw new TypeError('createEngine needs a store and keys');
    if ('records' in ports)
        throw new TypeError('createEngine takes a store; a record store is no port of a holder');
    const store = ports.store;
    if (!store || !ports.keys)
        throw new TypeError('createEngine needs a store and keys');
    return openEngine(() => oneValue(store), ports, modules, opts);
}
/**
 * Internal, in no entry point: an engine over a persistence of this library other than the store port
 * (rows.ts, and the rows test factories of testing.ts). The ports name neither `store` nor `records`.
 */
export async function createEngineOn(persistence, ports, modules, opts = {}) {
    if (typeof persistence !== 'function')
        throw new TypeError('createEngineOn needs a persistence');
    if (ports === null || typeof ports !== 'object')
        throw new TypeError('createEngineOn needs keys');
    if ('store' in ports || 'records' in ports)
        throw new TypeError('createEngineOn takes no store and no record store: its persistence is the one way');
    if (!ports.keys)
        throw new TypeError('createEngineOn needs keys');
    return openEngine(persistence, ports, modules, opts);
}
async function openEngine(persistence, ports, modules, opts) {
    const crypto = await resolveCrypto(ports.crypto);
    const engine = new HolderEngine(persistence, ports, crypto, modules, opts);
    await engine.load();
    return engine;
}
