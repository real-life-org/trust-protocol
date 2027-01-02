# @real-life/trust-protocol

**The Real Life Trust Protocol (RLTP), as running code.** Trust rooted in
encounters between people: two humans meet, recognize each other, and record
that recognition as verifiable credentials. Cryptography proves freshness and
authorship; only a human can witness a human.

This package is the reference library of the specification. It lives beside
the schemas and the test vectors it reproduces byte for byte. Published by the
[Real Life Organisation](https://real-life.org) under the Apache License 2.0;
the specification itself is licensed under CC BY 4.0.

- Specification, schemas and vectors: <https://trust-protocol.real-life.org>
- Zero runtime dependencies. WebCrypto only (Ed25519, X25519, HKDF,
  AES-256-GCM, SHA-256), with one scoped exception: a synchronous SHA-256
  (`sha256.ts`) digests local reconciliation views inside synchronous state
  transitions (the star and the group star). It never touches wire bytes,
  keys or MACs.
- No DOM, no storage, no network: the holder computes and verifies, the app
  stores its state and carries its envelopes.

## Install

```sh
npm i @real-life/trust-protocol
```

## The holder

`createHolder` is one person's device: its state behind the human acts, the
delivery channel's three calls and the views an app reads.

One person has one identity; with `seedKeys` it is derived from one root seed. A second device or a second app of the
same person cannot yet hold that identity: two stores over one root seed hold two states that
never reconcile, so never give the same root seed to a second store, at the same time or later.
Closing a holder and opening a new one over the same store and seed is the normal reopening.
The library does not
synchronize holder state between devices or apps. An app without access to the person's identity
creates its own; the contacts made under it stay with it.

```ts
import { createHolder, seedKeys } from '@real-life/trust-protocol'
import { InMemoryStore } from '@real-life/trust-protocol/testing'

const holder = await createHolder({ store: new InMemoryStore(), keys: seedKeys(rootSeed) })

// a human act: its time and an actId the app mints when the human acts
const shown = await holder.show({ when: Date.now(), actId: crypto.randomUUID() })
// shown.events carries the card to display; shown.outbound the envelopes to send

// the channel: one receive per arriving envelope, the adapter's reports,
// and resume on a timer (retries and due duties)
const got = await holder.receive(envelope, Date.now())
await holder.report({ digest, status: 'accepted' }, Date.now())
const { outbound, nextDueAt } = await holder.resume(Date.now())

// the views, read after each commit (subscribe announces them)
holder.subscribe(async () => render(await holder.contacts(), await holder.prompts()))
```

**Custody and the lock** (Delivery 0.85, RLTP-DEL-6120 to 6135). The
holder keeps every outbound document until a service takes it or the
holder gives it up, across a lock and the end of a process; a transport
takes what it hands over from the holder, never from a store of its own.
One `createHolder` is one opening of the store:

```ts
await holder.resume(Date.now())                      // the opening's first resume comes first
const view = await holder.pendingTransport(Date.now())
if (view.ok) for (const entry of view.entries) {
  // entry: digest, kind ('document' | 'ack'), envelope, recipient,
  // since (first submission), notAfter (deadline), held?, nextAttemptAt?, resend?
  // the check and the start of the send are one step of the holder
  await holder.handOver(entry, Date.now(), () => { transport.send(entry); return true })
}
// a lock or the end of the process: nothing issued before authorizes anything;
// it resolves once the operation running at the call has finished
await holder.close()
```

`pendingTransport` answers `{ok: false, code: 'not-resumed'}` until a
resume of this opening has completed (a resume that throws withdraws it
again). It names every outbox document neither terminal nor accepted
(held ones included) and every unsent ack, none past its deadline.
`handOver(entry, when, start)` checks an entry and calls `start` inside
the holder's queue, so nothing of this holder runs between the check and
the start of the send; it says yes only for an entry this opening issued
that is still pending, unchanged and before its deadline (`mayHandOver`
is the check alone). A document missing from the view is not to be sent.
A duplicate makes an answer due, stored with the ack and kept across a
lock: a `resend` entry beside the ack's retries, independent of their
state, ended by the begun hand-over; a duplicate while one is due is
answered by it (the same bytes). An app that fetches on more than one
line of a relationship (`bindings` of the contact view) names the line
at reception, `receive(env, when, { via: { domain, nonce } })`: the
holder keeps it with what it owes for the document and names it on the
ack it hands out and on its transport entries (`via`), so the ack goes
back where the document came from, also after a restart. An answer is
then due per line a duplicate arrived on, each a `resend` entry with its
own `via`; a report about such an entry carries its number (`resend`)
and leaves the ack's own retries as they are. The answer `receive`
hands out for a duplicate carries that number too (`Outbound.resend`):
an app that sends it itself puts the number into its report, and a
report that a service took it, or that it failed, ends that answer
alone. At most four answers are due for one document at once. The check is the opening's:
two openings over one store at once are not serialized with each other,
so an app keeps one opening per store (its writer lock), and releases
that lock, or starts the next opening, only after `await holder.close()`:
until then the operation running at the close may still commit. After `close()` every call rejects with
`InfraError('closed')` and `mayHandOver` answers false; the next opening
is a new `createHolder` over the same store. An ack is sent once a
service took it (`accepted`/`delivered` report), the adapter reports it
failed, or its horizon passes; an `awaiting-transport` report records
that the adapter holds it and ends nothing (RLTP-DEL-6330), and it stays
retained with its effect for a duplicate (6335).
`./adapters/vti-mediator` reconciles from the view
(`reconcile(view, holder, now)`); one adapter serves one opening, so the
next opening creates a new one. An app that names lines at reception
tells each adapter its line, `reconcile(view, holder, now, { line })`:
an entry that names a line is filed only by the adapter of that line and
stays due with the holder otherwise; an adapter given no line files no
entry that names one. The app persists the adapter's
`ackState()`, which carries the relationship's send state, and restores it
into the next adapter; it hands that adapter, through `answered(digest,
now)`, the valid acknowledgements, validated refusals and validated
`idConflict` answers that arrive for documents an earlier adapter
deposited, before the adapter's next `advance`. The reports a
collection carries (`acknowledged`, `receiverRefused`, `receiverRetry`, `answered`) are
applied before that collection's `conclude`, at the latest before the
next `advance`: the switch check counts them as applied, and one applied
late can let a relationship switch although its deposits were answered.
The send state holds the mode and the open routed deposits: this side's
documents accepted in `routed` and not yet answered (acknowledgements are
none, so a side that only acknowledges never switches by the deadline); an open
deposit 72 hours old switches the relationship to `direct`, and
so does a deposit the wire refuses as `'routed-refused'`, at once. A
refusal of direct delivery in `direct` (the carrier does not take
it, profile RLTP-VTI-3120), which the wire signals through
`directRefused()` from the moment the report arrives or reports as
`WireError('direct-refused')`, is recorded in the send state
(`directRefusedAt`): from then on the adapter hands
nothing over for the relationship, in this opening and every later one
restored from the snapshot, and each submission reads
`awaiting-transport(carrier-refused-retriable)` until its horizon. The
host reads `ackState()` for its final persist after the wire is closed
(the binding keeps `directRefused()` set past its close, and
`ackState()` still records it on a retired adapter); a report that
arrives after the wire closed is lost, and the next opening deposits
once more. A host
that persists only `concluded` and `pending` starts every opening in
`routed` with nothing open, so a relationship whose openings last less
than 72 hours never switches by the deadline; the mode in a restored
snapshot is as trustworthy as the host's store. The adapter absorbs a
byte-identical copy of a concluded item only for the give-up horizon
after its conclusion; a later copy reaches the holder, which absorbs it
and answers it with the stored acknowledgement. An open routed deposit
falls 72 hours plus the 30-day duplicate window after its acceptance, so
the send state stays bounded. A `submit()` without a
digest opens nothing: an app that sends only through `submit()` never
switches by the deadline. A `submit()` has no holder entry, so its
carried document's `issuedAt` is the call's instant: the same seal
submitted again in a later opening carries the same `id` under another
`issuedAt`, which a framework consumer may answer as `idConflict` (read
as an answer, RLTP-VTI-5030). The byte-identical repeat of RLTP-DEL-5040
holds on the `reconcile` path, whose `since` is the holder's. The consumer a wire registers with `onDeliver`
takes the payload with its authenticated sender and answers whether the
adapter took the frame; the wire names the counterpart's connection DID
(`counterpart()`), the `recipient` of every carried document.

**The carried document** (profile 0.30 §3b, §5; Delivery 0.85 §4.6).
The adapter wraps every sealed envelope at every attempt into the Trust
Tasks TSP binding envelope around a `sealed-envelope/0.1` document
(`wrapSealed(seal, {issuer, recipient, since})`: its `id` a UUID v8 of
seal and parties, `issuedAt` the entry's `since`), so every attempt is
byte-identical. On receipt it reads each payload with its sender
(`readBindingEnvelope`, total): a carried document whose parties are the
sender and this side becomes an item, its seal the bytes the holder
receives; everything that is no answer is logged (`wire.log`) and
acknowledged at the next step. A counterpart's `trust-task-error`
(0.2 to 0.6, RLTP-VTI-5015) or `trust-task-next-step/0.1` follows one
contract (profile RLTP-VTI-5065, 5070, 5080). Every open document has the `id` it travelled under —
custody entries and, beside them, `answerable` from `pendingTransport`:
the accepted documents not yet terminal (held marked) with envelope and
first submission, for binding only (Delivery RLTP-DEL-6150), which
`reconcile` files without ever attempting them — whether or not a
deposit runs. An answer binds by `inResponseTo.id`, else `threadId`;
until the opening's first `reconcile` (or `submit`) and while ids are
computed it waits, unacknowledged. It changes a submission only if its
authenticated sender is the recipient that submission's carried document
named. A bound answer is applied — a terminal refusal fails the
submission, a next step makes it `accepted` with `held`, which no
horizon ends — and travels in the next collection as
`answers: [{ queueId, submissionId, report }]`. The host's step:

```
const c = adapter.collect(now)
for (const item of c.items) await holder.receive(...)   // as before
for (const a of c.answers) await holder.report(a.report, now)
adapter.conclude(c, now)                                 // acknowledges both
await store.put(adapter.ackState())                      // the host's snapshot, after the conclusion
```

Conclude also a collection whose `items` are empty when it carries
`answers`. If a `holder.report` throws, do not conclude (or `keep` the
answer's `queueId`): the answer stays unacknowledged and comes again. An
answer is acknowledged at the mediator only at the conclusion, so a
crash before it leaves the answer there; it comes again, binds again, and
the holder's report is idempotent. That an answer also answers an open
routed deposit lives in the ack state: persist `ackState()` after the
conclusion, and hand a successor restored from an earlier snapshot the
holder's outcomes through `answered(digest, now)`. An answer that binds
nothing is acknowledged at the next step. While the wire names no
counterpart (`counterpart()` null), answers wait. Waiting and bound
answers count toward the queue floor (64 and 1 MiB); beyond it the
adapter does not take one, and the mediator keeps it.

**The timer.** Every act, receive and resume may name `nextDueAt`: the
earliest time something is due, delivery work (retries, duties, acks)
and expiry work (a prompt's expiry, an act's timeout or lifetime, an aging
challenge, the retention of the effect cache, the journal, the outbox and
the address keys) alike. The app keeps one timer at the earliest
`nextDueAt` it was given; when it fires, it calls `tick(now)` and then
`resume(now)`, sends the outbound and sets the timer anew. A `tick` can fail,
and the library sets no timer of its own: catch its error apart from the
`resume`, call `resume(now)` all the same, send what it returns and set the
timer to the time it names. An app that lets the error end the round reaches
neither, and nothing wakes it again. Where the `resume` fails too, no time is
named: the app tries again after a pause of its own.

Where a `resume` leaves work, its `nextDueAt` is the `now` it was given: call it again at once,
until it names a later time or none. What it returned can be sent meanwhile;
`pendingTransport` answers after the first. The same holds of a `tick`, whose
`nextDueAt` counts among those the timer is set to: while a `tick` has
something to do, a `resume` names a time a second after its own, for the timer.
So the first `resume` of an opening is enough to find what passed its time
while the holder was closed. Where a `tick` fails, or the question whether one
has something to do, no other operation is touched by it: the `nextDueAt` they
return asks for one `tick`, which then says what is wrong, and for the next a
day later. That time reaches the app by its calls alone, so the `resume` after
a failed `tick` is what keeps the timer. A `tick` that is called before that
day is over and fails again leaves the time where it stands. Where any call
throws `unknown-commit-outcome`, its times are lost: see "After a commit of
unknown outcome" below.

Over a `Store` one `resume` is one commit, whatever is owed. Over a store that
bounds a commit (the rows of `./rows` and of `./testing`, experimental) one
`resume` changes about a quarter of what one commit carries and leaves the
rest. A piece of work that no commit carries (toward a contact that let its
relationship grow too large) is set aside: it stays owed, the `resume`
completes without it, and `pendingTransport` answers. The event
`work.oversized` names it when it is set aside, and once more after an opening
of the holder; it is tried again when what it rewrites has changed, and once a
day. An act or a `receive` that has to rewrite that relationship throws
`InfraError('store-capacity')` and changes nothing. That can be one about
another contact: the relationship holds the ids of the contacts its
counterpart's star names.

A `tick` is bounded in the same way: after a long absence more can be over
than one commit carries. What belongs together leaves together, an act of the
journal with the documents it alone names, an address key with its tombstone;
between two ticks the holder is in a state like any other. What is over and
not gone yet still counts: an act repeated then is answered from the journal.
A piece of a `tick` that no commit carries is set aside too, and
`work.oversized` names it with `work: 'expiry'`. It stays past its time until
it goes: a retired address key in it is still accepted, a probe still kept.
That is so for the keys and probes of a relationship that grew too large; the
others leave at their time.

Every act returns `{ok: true, outbound, events} | {ok: false, code, ref?}`;
`code` is a closed union, `ref` names the rule where one applies. Every
`outbound` item is pure JSON (`digest`, `envelope`, `type`, `threadId`,
`recipient`, `attempt`); the app delivers it to the device holding
`envelope.rkid` and reports what its transport saw by `digest`.

A transport that has many outcomes at once, as after a `resume` that owed
something to every contact, reports them in one commit:

```ts
import { type DeliveryReport, type Holder, InfraError, type Outbound, type TransportEntry } from '@real-life/trust-protocol'

/** What an app keeps beside its holder. `reports`: the one queue of reports, in the order they came; newer ones are put
 *  at its end, also while one of these functions runs, and one of them runs at a time. `timer`: the time it is set to,
 *  the earliest one named. `send` gives to the transport what it does not have yet, by digest, attempt and resend. */
interface App {
  holder: Holder
  reports: DeliveryReport[]
  timer: number | undefined
  send (item: Outbound | TransportEntry): void
  failed (error: unknown): void
}
const wakeAt = (app: App, due: number | undefined): void => {
  if (due !== undefined) app.timer = Math.min(app.timer ?? Infinity, due)
}
const outcomeUnknown = (e: unknown): boolean => e instanceof InfraError && e.code === 'unknown-commit-outcome'

/** Whenever the transport reported. What it throws leaves the queue with what was not taken, or may have been. */
async function reportAll (app: App, when: number, size = 25): Promise<void> {
  while (app.reports.length > 0) {
    const { taken, results } = await app.holder.reportBatch(app.reports.slice(0, size), when)
    app.reports.splice(0, taken)                            // taken is at least 1
    for (const r of results) if (r.ok) wakeAt(app, r.nextDueAt)   // now: a later batch may throw
    await new Promise((resolve) => setTimeout(resolve, 0))  // the event loop turns
  }
}

/** When the timer fires. A `tick` that fails does not keep the `resume` from running. */
async function round (app: App, when: number): Promise<void> {
  app.timer = undefined
  let unknown: unknown
  try {
    for (let again = true; again;) {
      const r = await app.holder.tick(when)
      again = r.ok && r.nextDueAt === when
      if (r.ok && !again) wakeAt(app, r.nextDueAt)
    }
  } catch (e) { if (outcomeUnknown(e)) unknown = e; else app.failed(e) }
  for (let again = true; again;) {
    const r = await app.holder.resume(when)
    for (const o of r.outbound) app.send(o)
    again = r.nextDueAt === when
    if (!again) wakeAt(app, r.nextDueAt)
  }
  if (unknown !== undefined) throw unknown
}

/** After an opening, and after any call that threw `unknown-commit-outcome`: what has no answer again, then what is due,
 *  then what the transport does not have. Where it throws, it is called again after a pause. */
async function takeUp (app: App, when: number): Promise<void> {
  await reportAll(app, when)
  // here an act without an answer is repeated under its actId, and a document without one is received again
  await round(app, when)
  const view = await app.holder.pendingTransport(when)
  if (view.ok) for (const entry of view.entries) await app.holder.handOver(entry, when, () => { app.send(entry); return true })
}
```

`reportBatch(reports, when)` applies the reports in order, all at
`when`, and commits them together. But for the two things named next,
the state is that of the same reports made one by one with `report` at
that time, each entry of `results` says what `report` would have
answered in that place, and the events are the same in the same order.
The two only stood between two reports, and are not said. A waiting
reason (`awaiting-transport`) whose next report in the batch about the
same document is a waiting reason again is answered `ok`, and the rest
is as if it had not been reported: the last one counts, and a module
derives no event from the others. A module's hook that runs for a report
between the two (a failure handler) and reads where that other document
waits finds what stood before: what it writes of it can differ from what
it writes after single reports, and nothing else of the state does. No
module of the library reads it there. And work for a `tick` that one
report of the batch makes and a later one undoes is named by no
`nextDueAt`. What differs: the batch is one commit with one `commitSeq`,
so the numbers in `eventId` and `commitSeq` of the events are others;
subscribers are called once, with the events of all; and no act,
document or read of the holder comes between two reports of a batch. A
report the holder refuses (`unknown-digest`) is an entry of `results`
and stops nothing. `taken` says how many were taken, from the front: at
most `REPORT_BATCH_MAX` (256), and fewer where the store's one commit
does not carry them all. The rest is not applied; the app hands it in
again. What counts is the size of the one commit: `accepted` and
`delivered` of a star whose row alone is too large are taken together,
where `report` refuses the `accepted`. The call rejects, with nothing
committed, where one of the first 256 is no report, whatever document it
names (a status, a reason or a refusal's code outside their sets; single
`report` rejects it too; what stands after the first 256 is not looked
at, and rejects the call it is handed in with), where no commit carries
even the first report (`store-capacity`), or where the store fails.
`report`, one by one, then says which it is.

**After a commit of unknown outcome.** Any call that commits can throw
`InfraError('unknown-commit-outcome')`: the store's answer was lost, and
the commit was written or not. With the answer the app loses the
`nextDueAt` and the `outbound` in it, and no later call repeats them. It
takes up as after an opening:

1. The reports that have no answer are handed in again, in the same
   order, before any newer report about the same documents. An act is
   repeated under its `actId`, a document received again.
2. `tick(now)` and `resume(now)` are called at the present, without
   waiting for a time, as when the timer fires; the timer is set to the
   times they name.
3. What `pendingTransport` names and the transport does not have is handed
   over.

Whatever the lost answer named is due then, or is named by the `resume`,
or stands in `pendingTransport`. Until it has taken up, the app has no
time for what the lost commit made due.

What becomes of the reports handed in again depends on what the holder
knows:

- **The commit was written, and the opening is the same.** Its events are
  announced once, before the next call runs. The reports are not applied
  again, so a newer report that came in between all the same stands. Each
  is answered as `ok`, or refused as it was, with no events and no
  `nextDueAt`. The same reports are those that say the same in the same
  order, handed in whole, in pieces from the front, or with others behind
  them, which are then not taken yet (`taken`). Compared is what the holder
  goes by: `digest`, `status`, `resend`, the `reason` of `failed` and
  `awaiting-transport`, the `code` of a refusal by the receiver, and the
  `held` of `accepted`; `late` and members the form does not know are not.
  Until they come, an equal report is taken for them. The last eight such
  commits are remembered, each until its reports are handed in again, and
  none after `close`. Of more than eight the reports of the oldest are
  applied again when they come, and can take the place of a newer waiting
  reason.
- **It was not written.** The reports are applied as if for the first
  time.
- **The store was opened again, or has another writer.** Nothing is known
  of the first time, and the reports are applied to what stands. What is
  there already changes nothing and is said in no event, those a module
  derives included; the events of the lost commit are announced by nobody.

In the last two cases a waiting reason takes the place of a newer one:
hence the order.

Where another
opening of the store commits meanwhile, the whole batch is formed again,
a limited number of times (then `commit-conflict`): one more reason for
small ones. The reports of a batch are applied without a pause, in a
time that grows with their number and with the number of contacts. An
app that has to stay responsive meanwhile hands in batches of 10 to 25,
and lets its event loop turn between them: that saves most of what a
batch saves. Measured in Node, 100 `accepted` reports at 300 contacts
over a store of one value in memory, the whole time and the longest
block, each the range of several measurements: singly about 10 s and 0.1
to 0.2 s, in batches of 25 0.7 to 0.8 s and 0.2 to 0.45 s, as one batch
0.4 to 0.5 s and as long a block. The blocks of small batches differ
that much because every commit writes the whole state and the garbage
collector comes in between.

The human acts: `show`, `scan`, `captureSentCard`, `counter` (the encounter),
`decide` (a prompt: confirm an encounter, which is asked only while a
confirmation would change something: not for a later meeting of two who
confirmed each other and whose credentials arrived; accept an invitation, take up or
consent to an introduction, confirm a shared-connect proposal),
`sharedConnectShow`, `sharedConnectPropose`, `sharedConnectBack` (the ceremony
across apps; the document the carrier delivers goes to `sharedConnectReceive`,
a back-code the camera read to `sharedConnectReadBack`, not human),
`trust` (refused `not-met` toward a shared-connect contact that did not
meet), `untrust`, `pauseTrust`, `setClass`,
`setGroupClass`, `merge`, `depart`, `rename`, `setProfile`, `foundPersonalCommunity`,
`foundGroup`, `invite`, `leaveGroup`,
`vouchFor`, `introduce`, `sendMessage`, `block`, `unblock`, `rotateAnchor`,
`addDevice`, `revokeDevice`. The acts that set something toward a contact
(`trust`, `untrust`, `pauseTrust`, `setClass`, `setGroupClass`, `block`,
`unblock`) take `ifJoined`, the contact's `ContactView.joined` as the caller
read it: one that lifts is refused `contact-joined` while the contact is
made of something else than it was then (an entry merged in, a
relationship chained on, or one that left), one that restricts runs
anyway. The mark holds no history: where what was joined in has left
again, it is the mark from before and the act runs. Not
human: `receive`, `report`, `reportBatch`, `resume`, `tick`, `recover`, `takeMessages`,
`syncGroups` (ask the group's members for the log when the app comes back
online), and, experimental, `takeOwn` (`own.take`: records of the own
devices and original envelopes go into the holder's stock, see
[The own devices' records](#the-own-devices-records-experimental)).
Reads: `contacts`, `contact`, `groups`, `pendingJoins`, `groupProvenance`,
`profile`,
`prompts`, `inbox`, `deliveryStatus`, `deviceKey`, `ownSent`, `replay`, `snapshot`,
`subscribe`, `views`.

**Several views at one commit.** Each read above takes its own snapshot of
the store. `views()` reads the store once and returns a `HolderViews`: the
same views as methods (`groupProvenance` asynchronous), all at its
`commitSeq`, evaluated when called, without another read. It stays at that
commit after later ones and keeps the whole state alive, so a caller that
needs several views together holds it only while it computes. The object
and its answers are deep-frozen.

**Who a member is.** `groups()` lists each group's members by member
anchor. A member carries a `contactId` where the holder knows which
contact it is: over the invitation between the two, or because the
contact's sealed group star proved it (Trust 5530–5580; sent by default
only to a contact one trusts). The blinded group star alone says that a
contact shares the group (`ContactView.sharedGroups`), not which member
it is. The proof is kept per relationship; while a relationship
stands behind two contact entries that have not merged (after a
re-encounter under a new anchor generation), which of them gave it is
open and the member carries no `contactId`.

**Between the accept and the welcome.** `pendingJoins()` lists the
invitations the holder accepted and whose inviter has not answered yet:
the group's id and name, the inviting contact, and until when the
invitation holds. The group appears in `groups()` with the welcome.

**Who invited whom** (Membership RLTP-MT-3400, RLTP-MT-8070).
`groupProvenance(groupId)` answers, per member anchor of the group's
current members, the member anchors whose signed invites its canonical
admissions enclose. It is read from the log, so every member reads the
same; where two members admitted the same person at once it lists both;
the founder has no entry. An inviter who has left since is named by its
anchor and is no entry of `GroupView.members`.

**Delivery hints** (Encounter RLTP-ENC-6080, 6090; Identity §7a.3; VTI
Mediator Adapter Profile 0.30 §1b). `show` and `scan` take a carrier
offer, `carrier: {nonce, deliveryHints}`: the relationship's carrier
nonce N (32 bytes the app draws fresh) and the hints the app built from
the connection DID of N's carrier context (`keys.carrierContext(N, C)`). The card (the displayed
card, or the scanner's sent card) carries the hints under its proof, and
N enters the register under the relationship the card opens — at `show`
already, as the card's pair label does. More than eight hints or a hint
over 512 characters is `card-invalid` with `ref` `RLTP-ENC-6090`; an
offer without a hint, or with a hint that is no string, is
`card-invalid` without a `ref`; a nonce
that is not 32 bytes or that the register already holds is
`carrier-nonce-invalid`. The offer is act input, journaled with the act.
The library interprets no hint. Each relationship of a contact view names
the own canonical carrier-nonce entry (`carrierNonce: {nonce,
generation}`) and the counterpart's hints from the card of the enactment
that opened it (`counterpartDeliveryHints`); a re-encounter chained into
the relationship changes neither, and the chained relationship is no
relationship of the view any more. Its N is not lost: `bindings` lists
every carrier binding the relationship is reached on, its own (`sends:
true`, the two fields above) and one for each relationship united or
chained into it whose card offered an N, as long as the key of a tuple
opened under it is held. A binding names the id of the relationship it
was opened under (`domain`, which stays the same after a union), its
canonical nonce entry, the own key-agreement ids of its tuples (`rkids`)
and the counterpart's hints from the card of that enactment. At most one
binding sends: the relationship's own, where it holds an N (`sends:
true`). A relationship whose first card offered no N has no binding of
its own, and then none sends. A binding that came in by a union or a
chain is fetched from only (`sends: false`), also where it is the only
one. What follows is the app's part, the library only names the
bindings: to keep fetching what the counterpart deposited at a binding
that no longer sends, an app runs one adapter instance per binding,
keeps the instance's state under `domain` and nonce, and closes nothing
that `bindings` lists because its id appears in `chainedFrom`; to answer
on the binding a document arrived on, it records that binding with what
it fetched. The
library offers no rotation or replacement of N (profile RLTP-VTI-1245);
with its one writer per holder, `carrierNonce` is the N the counterpart
saw. The VTI adapter module builds and reads the hint:
`deliveryHintOf(context.connection)` (the connection DID the adapter
opened from the same context runs under),
`readDeliveryHint(hint, C)`, `readDeliveryHints(hints, C, {connection})`
(profile §1b; total readers, three members or a fourth `rltpEgress`
ignored, a hint naming `self`'s connection DID ignored).

```ts
import { deliveryHintOf } from '@real-life/trust-protocol/adapters/vti-mediator'

// keys: the holder's KeyProvider; the app opens MediatorCarrierAdapter.open(context, wire) from the same context
const nonce = crypto.getRandomValues(new Uint8Array(32))
const context = await keys.carrierContext!(nonce, C)
const hint = deliveryHintOf(context.connection)
const shown = await holder.show({ when: Date.now(), actId: crypto.randomUUID(), carrier: { nonce, deliveryHints: [hint] } })
const [rel] = (await holder.contacts())[0]?.relationships ?? []
// rel?.carrierNonce: this side's N; rel?.counterpartDeliveryHints: the counterpart's hints, as signed
```

One actId, one result: every human act is journaled under its actId with
its result. A repeat under the same actId answers the journaled events
(for `sendMessage` the same `mid`) at any clock and across a lock and a
new opening; it never runs the act again, and another input under the
same actId is `actid-conflict`. `replay(actId, when)` reads that result
without the act: `{ok: true, result: {actId, commitSeq, at, events,
outbound}}` (each document with `live`: whether a repeat at `when` would
hand it out), or `{ok: false, code: 'unknown-act'}`. It commits nothing and
needs no keys. The journal keeps an act for max(P90D, the retry horizon)
after its commit and after the last step of each of its documents
(delivered or failed; one not yet terminal keeps it), counted in holder
time and removed by the tick that is due (an act without documents
names no deadline of its own; the next `resume` names it, a `tick`
does not); after that its actId is unknown. An app that does not know whether an act committed (a crash, an
`unknown-commit-outcome`, a lock) asks `replay` and does not repeat the act
blind: `unknown-act` means the act did not commit or has left the
journal, and acting anew is the human's decision. Custody:
`pendingTransport`, `handOver`, `mayHandOver`, `close`, `closed`.

## What the root exports

- `createHolder` and its types (`Holder`, `HolderOptions`, `HumanActOptions`, `ContactActOptions`, `CarrierOffer`,
  `HolderSnapshot`, `HolderViews`).
- The ports: `Store`, `KeyProvider`, `Entropy`, `Log`, `Access`,
  `RetryPolicy`, `DeliveryReport`, `Outbound`; `seedKeys(seed)` is the
  default KeyProvider, `randomEntropy` the default Entropy.
- The carrier context (D7, issue #219): `KeyProvider.carrierContext(N, C)` gives the principal
  (with `sign`) and the connection DID of one relationship at one carrier from one call, frozen,
  without `N`. A host builds the adapter (`MediatorCarrierAdapter.open(context, wire)`), the
  delivery hint (`deliveryHintOf(context.connection)`) and the holder's carrier proofs
  (`holderContextOf(context, rkid, generation)`) from it and never holds the root. The root-based
  `MediatorCarrierAdapter.create`, `deliveryHint`, `holderContext`, `carrierPrincipal` and
  `carrierScopedIdentity` are deprecated (the last two stay in `./internal`).
- Experimental: `KeyProvider.loginLogKey(service, subjectMethod, role, index)` (D8), one key of
  the person's login identifier toward one service (an update key of its DID log, or the key the
  login signs with): the public key and a signing callback, the key stays inside. `service` is a
  `VerifiedService` from `./login` (the type is in the root export); anything else, and a
  deactivated service, is refused. See [The login's building blocks](#the-logins-building-blocks-experimental).
- Experimental: the limits of the own devices' stock, `OWN_LIMITS` and `ACK_LIMITS`, and the types
  `OwnSentView`, `TakeDetail`, `TakeOutcome`, `RereadOutcome`. See [The own devices' records](#the-own-devices-records-experimental).
- The views: `ContactView` (with `sharedConnect`: the origin and class of a
  shared-connect contact, and `joined`: what the contact is made of, the mark a caller passes to a contact act as `ifJoined`), `GroupView`, `PromptView`, `ProfileView`,
  `InboxMessageView`, `DeliveryStatusView`, `SharedConnectView` and their parts.
- The results and events: `ActResult`, `ReceiveResult`, `ResumeResult`,
  `InfraError`, `CryptoUnavailableError`, `HolderEvent`.
- The state as an opaque type (`HolderState`), `decodeState`, `CODEC`,
  `StateCodecError`, and `storeContract`, the suite a Store adapter passes.
- Experimental: the record store, the port of a holder opened through `./rows`: `RecordStore`
  and its types (`RecordKey`, `RecordRow`, `RecordHead`, `RecordChange`, …), `RecordStoreError`,
  `RECORD_LIMITS`, the checks of a request (`recordCommitRequest`, `recordGetRequest`, `recordScanRequest`,
  `recordKindFits`) and `recordTextBytes`. See [State, codec and storage](#state-codec-and-storage).
- The pure wire builders and verifiers of every layer (`core`, `crypto`,
  `identity`, `profile`, `encounter`, `membership`, `message` —
  `MESSAGE_TYPE`, `messageKeyOf`, `messageMac`, `messageProblem`,
  `messageShapeOk` and the constants of Message Tasks 0.2 —,
  `introduction`, `delivery`, `carrier-identity`, `carrier`,
  `carrier-holder`), and two
  namespaces of pure forms: `visibility` (anchor, star, group star,
  continuity, acks) and `ceremony` (the encounter's, the group's and the
  introduction's forms). In `visibility`, `macU(keyBytes, msg)` is the
  HMAC-SHA-256 of a text in the MAC encoding; `macKey(keyBytes)` imports
  its key once and `macUBy(key, msg)` computes the same MAC under it, for
  many texts under one key.

Other entry points:

| Entry point | What it holds |
|---|---|
| `./testing` | `InMemoryStore`, `memoryLog`, `scriptedEntropy`, `storeContract`, `InMemoryRecordStore` and `recordStoreContract` (experimental), `createRowsHolder`, `createRowsEngine`, `rowsStock`, `moveToRows` and `clearMove` (experimental, test stocks only: a holder on the rows test format in a record store the factory creates, the explicit move of such a stock's one value into that format, and the clearing of a move whose mover has ended, at the version observed), `createLogicalHolder`, `createLogicalEngine`, `logicalStock`, `logicalStockFrom`, `createLogicalHolderOn`, `writeLogicalStockFrom`, `moveToLogicalRows` and `clearMoveOn` (experimental, test stocks only, the last four over a record store the caller gives, the last two the explicit move of a one-value stock into the format and the clearing of a move whose mover has ended; a result of the move says itself what the call did, and in `stock` what stands now: `inForce`, which stock; `next`, whether another call or an opening can help, with `why` where it is `stop`; `leftover`, whether a clearing is due: the logical rows test format, a record row per row of the cut, where a commit writes the rows the act changed; `logicalStock()` makes an empty stock and takes nothing; every other one but `clearMoveOn`, and the `state` of a stock, takes the host's row key, a non-extractable WebCrypto key for HMAC with SHA-256 of at least 256 bits, from which the keys of the rows are derived; a stock whose head this library has no rule for is refused as `store-unsupported`, one in which a state row is missing, too many or older than its head as `store-damaged`; not noticed are an earlier stock put back whole (its head and its rows together, the rows changed since being enough), a row's text changed under its unchanged id, and a stock emptied), `emptyState`, `stateBuilder`, `freezeDeep`, `sampleState`, `openPromptModule`, the invariant checks, `forgeMapping` (deniability, Trust 6.1), `SCHEMAS` and the generated `wire` types. For tests, vectors and adapter authors; not for production holders. |
| `./rows` | Experimental; the format has a test name. A holder over the rows of a `RecordStore` instead of the one value of a `Store`: `createHolderOnRecords`, `moveToRecords`, `clearMoveToRecords` and the types of their options and results. See [A holder over rows](#a-holder-over-rows-experimental). |
| `./internal` | The structural `HolderState`, `encodeState` and the codec chain, the engine's module types, the pure view functions, the modules' factories and pure reads. For the library's own modules and tests; not an app contract. |
| `./did-log` | Experimental. A did:webvh-format log of a login identifier: `create`, `rotate`, `deactivate` (signing through a `Signer`, never a private key; what they return verifies under the same profile), `verify`, `toJsonl`, `fromJsonl`, `loginKeys`, `didOf`, `didDocument`, `multikey`, `rawOfMultikey`, `keyHash`, and the profiles `vh`, `scidVh`, `webvh(host)`, `webvhSyntax`. See [A did:webvh-format log](#a-didwebvh-format-log-experimental). |
| `./did-resolve` | Experimental. From a DID to its Ed25519 keys, without a request of its own: `resolveDid`, `keyNamed`. See [From a DID to its keys](#from-a-did-to-its-keys-experimental). |
| `./login` | Experimental. The building blocks of the wallet side of a login, without the flow: the compact JWS (`jwsSignWith`, `jwsRead`, `jwsVerify`, `edVerify`; EdDSA only), the verified service (`locate`, `verifyService`, `serviceOf`, `isVerifiedService`) and `keyContext`, the profile (`readLink`, `checkRequestObject`, `checkWindow`, `windowHolds`, `subjectSupported`, `onOrigin` and its constants) and the transport (`limitedTransport`, `fetchSend`, `LOGIN_LIMITS`). See [The login's building blocks](#the-logins-building-blocks-experimental). |
| `./login-service` | Experimental. Building blocks of the service's side of a login, without a flow: the window of an attempt, the signed Request Object and the outer link, each checked with the wallet side's reader (`windowFrom`, `signRequestObject`, `requestLength`, `loginLink`); the check of an ID token against the verified head of the log it came with (`checkIdToken`, `tokenWindowHolds`); the one rule for a name and a picture on both sides (`nameTaken`, `pictureTaken`, `givenOf`, `readProfileClaims`); who may read which answer across origins (`loginResponseHeaders`, `LOGIN_SERVICE_LIMITS`); the store of a service and its verifier (`LoginStore`, `createVerifier`); the service's own identifier and its attempts, from a start to the admitted login in the browser's hands (`createLoginService`). See [The service's side of a login](#the-services-side-of-a-login-experimental). |
| `./adapters/vti-mediator/software-keys` | `connectionSeed(connection)`: the 32-byte seed of a carrier context's connection DID, for a wire over OpenVTC's packages, which take raw key bytes. Released only for a context of `seedKeys(seed, { exportConnectionSeed: true })`; any other connection throws. Goes away once OpenVTC takes signing and agreement callbacks. |
| `./adapters/vti-mediator` | The VTI mediator as a transport adapter (profile 0.30): every sealed envelope carried as a `sealed-envelope/0.1` document in the Trust Tasks TSP binding (`wrapSealed`, `readBindingEnvelope`), a counterpart's `trust-task-error` and `trust-task-next-step` bound by the carried document's `id` and applied (`readTrustTaskNextStep`; `accepted` with `held`); its submission states as `DeliveryReport`, collection and ack handling, the selective conclusion of a collection (`conclude(c, now, {keep})`, `concludable(result)`: a `failed(rate-limited)` item stays with the carrier), the sending form of §3a: every deposit names its `SendMode` (`routed`, or `direct` after the one-way switch of RLTP-VTI-3130), the send state (mode, open routed deposits) travels in `AckState.send` (a `submit()` without a digest opens nothing), a `WireError('routed-refused')` switches at once, a refusal of direct delivery in `direct` (`wire.directRefused?()`, or `WireError('direct-refused')`) is recorded as `AckState.send.directRefusedAt` and stops every hand-over across openings, a wire without `queueEmpty()` never completes a collection and so never switches, `answered(digest, now)` carries the holder's answers to a later instance, `depositAddressing(mode, self, peerConnection, carrier)` gives both layers' addressing, `MediatorCarrierAdapter.open(context, wire)` opens from a carrier context and refuses a wire whose `connectionDid` is not the context's, and `deliveryHintOf(connection)`, `readDeliveryHint(hint, C)`, `readDeliveryHints(hints, C, self)` build and read the delivery hint of §1b (total readers), and `readTrustTaskError(doc)` reads a counterpart's `trust-task-error` of a version in `TRUST_TASK_ERROR_TYPES` (0.2 to 0.6; RLTP-VTI-5015) into a verdict (§5, total), whose retry `receiverRetry(id, retryAfter)` takes. |

## A did:webvh-format log (experimental)

`@real-life/trust-protocol/did-log` writes and verifies the log of a login
identifier in the did:webvh 1.0 format, without witnesses, watchers or a web
location. The method's name is a parameter (`Profile`): the profiles `vh`
(`did:vh:{SCID}`), `scidVh` (`did:scid:vh:1:{SCID}`) and `webvh(host)`
(`did:webvh:{SCID}:<host>`) ship with it, and none is built into the code.
did:vh is an editor's draft at DIF; which name a login identifier takes is
open (didwebvh#305). The module is experimental and may change in any
release.

- `create`, `rotate` and `deactivate` sign each entry through a `Signer`
  (`{ publicKey, sign }`, raw Ed25519 over the bytes given); the private key
  stays with the caller. They take the time of the entry as input: the
  caller passes the current time; the module reads no clock and draws no
  randomness.
- What `create`, `rotate` and `deactivate` return, `verify` takes under the
  same profile (with the time of the last written entry as its clock: the
  rule "not in the future" is the verifier's); otherwise they throw and
  return nothing. `rotate` and `deactivate` take the `profile` and verify the
  log they continue first. Every public key they are given must be 32 bytes;
  a signer that fails ends them in an `Error` with the failure as its cause.
  The values of options, profile and signer are read once, when the call
  begins: a change the caller makes to them afterwards changes nothing. The
  two functions a caller hands in (`sign`, a profile's `syntax`) are called
  with the caller's object as `this` and are the caller's code.
- A profile's `did` must contain `{SCID}` (otherwise the DID is not bound to
  the first entry). Its `syntax` must be a pure function (the same `id`, the
  same answer); only then does the promise above hold for a profile of the
  caller's. The three profiles that ship with the module meet it.
- An entry nests at most 32 levels; a deeper one is `invalid`.
- `loginKeys(doc)` is the one rule for which keys of a document a login can
  use; `create` and `rotate` check their result with it before signing and
  throw unless it yields at least one key, the expected ones.
  `deactivate` does not ask for one: a deactivated identifier logs no one in.
- `verify(log, { profile, now })` copies its input and answers `ok` (with
  the versions and the head), `invalid` or `unsupported` (a version or a
  feature not built, reported once the rest of the entry verifies; an entry
  with an unknown version of `method` is not processed further); each
  failure names the entry and the reason. Nothing in the log makes it throw;
  unusable options do (a profile of the wrong form, `now` that is not a Date
  with a finite time, a negative or non-finite `toleranceSec`, a `did` that
  is not a string).
- `fromJsonl` reads the JSON Lines form strictly (at most one final
  newline; no line that names a member twice in one object); `toJsonl`
  writes it.
- A did:webvh log with `portable: true` verifies as long as the DID stays at
  its location. An entry that moves it is `unsupported` while `portable` is in
  force and `invalid` otherwise. `verifyService` of `./login` refuses every
  portable service DID.
- Not built: witnesses, watchers, the move of a portable DID (each
  `unsupported`, witnesses and watchers when the rest of the entry verifies),
  resolving over the web, a verifier that holds state.

Where the module reads the method texts one way among several:
`src/did-log/NOTES.md` (published with the package).

```ts
import { create, rotate, verify, vh, type Signer } from '@real-life/trust-protocol/did-log'

declare const updateKey: Signer, nextKey: Signer
declare const nextPublicKey: Uint8Array, afterNextPublicKey: Uint8Array, authKey: Uint8Array, newAuthKey: Uint8Array

let log = await create({ profile: vh, updateKey, next: [nextPublicKey], authKey, time: '2026-11-28T10:00:00Z' })
log = await rotate(log, { profile: vh, signer: nextKey, next: [afterNextPublicKey], authKey: newAuthKey, time: '2026-11-29T10:00:00Z' })
const checked = await verify(log, { profile: vh, now: new Date() })
if (checked.ok) {
  // checked.did, checked.head.doc: the DID and its current document
}
```

## From a DID to its keys (experimental)

`@real-life/trust-protocol/did-resolve` answers which Ed25519 keys a DID names
for a login (`authentication`) and for the proof of a credential
(`assertionMethod`), in one form for did:key, did:peer (0, 2 and 4) and
did:webvh 1.0. It sends no request: what a DID does not carry itself, the
result names, and the caller brings it.

```ts
import { resolveDid, keyNamed } from '@real-life/trust-protocol/did-resolve'

declare const credential: { issuer: string, proof: { verificationMethod: string } }
declare const logBesideTheCredential: string | undefined

let r = await resolveDid(credential.issuer, { now: new Date() })
if (!r.ok && r.kind === 'needs-log') {
  const log = logBesideTheCredential ?? await (await fetch(r.logUrl)).text()
  r = await resolveDid(credential.issuer, { now: new Date(), log })
}
if (r.ok && !r.deactivated) {
  const key = keyNamed(r, credential.proof.verificationMethod, 'assertionMethod')
}
```

- `kind` is `invalid`, `unsupported` (another method, a key that is not
  Ed25519, a feature of did:webvh that is not built), `needs-log` or
  `needs-long-form` (a short did:peer:4; pass long forms as `longForms`).
- `names` lists every writing of the DID that `keyNamed` takes: the DID, and for
  a did:peer:4 its short form and the long form that was checked.
- **A request tells the host of the DID that somebody looks at it.** A log
  that travels with the credential does not.
- **A log can be cut off.** What is left verifies, with the keys of its last
  entry: whoever brings the log can withhold a later key change or the end of
  the DID. `versionId` and `versionTime` say which version was read.
- The keys are those of the last entry, not those in force when something was
  signed. A key says nothing about the validity of a credential or about trust.
- `logUrl` is an address the DID names, so a stranger may have chosen it. A
  server that fetches it guards its own network and bounds time and size.
- The caller bounds the length of a DID and of a log it takes from outside.

## The own devices' records (experimental)

`@real-life/trust-protocol/own-log` holds the private profile
`x-own-log`, in its versions 0.1 (`OWN_LOG`) and 0.2 (`OWN_LOG_2`;
`OWN_LOG_VERSIONS` lists both): the records the devices of one person
keep for each other in the log of the person's own community. It may change or go
without a major version, and no application should build on it yet. The
library exchanges nothing between two holders; an application carries
the records from one device to the other and hands them to the holder
(`takeOwn`).

- `device.admit`: the founding member of the personal community admits a
  device: its key, its key for agreement, an id and the pairing attempt.
  Signed by the founder's member anchor (`ownRootOf(state)` names it).
- `message.sent`: a device says it sealed and handed out a message: the
  act, the contact, the document's digest, thread and channel, the hash
  of the envelope as handed out (`envelopeHash`), its lifetime. Signed by
  the device's key (`deviceKey(name, context)`); its one parent is the
  admission of that key.
- Version 0.2 says the same in another encoding: other member names
  (`type`, `community`, `prev`, `by`, `claims`, `proof`), the kinds
  `admit` and `sent`, the lifetime as `expiresAtMs`, and signed bytes that
  begin with the version and a line feed. A record names its parent by the
  parent's id, whatever version the parent is of.
- `recordId` is the digest of the canonical bytes that are signed
  (`signingInput`: every member but the signature, in the encoding of the
  version). `read` is the one way in: of either version a copy in one
  form (`OwnRecord`, in the names of 0.1, `v` the version it came in) with
  its canonical bytes, or `malformed` (also
  what cannot be written canonically), `oversize` (more than
  `OWN_RECORD_BOUND` bytes in its canonical form with the signature) or
  `unsupported` (another version of the profile; the caller keeps what it
  was handed). It never throws. `signRecord` signs a draft through a
  capability in the version the draft names and returns the record as it
  travels (`OwnWire`; `wireOf` gives that form of a read record), only
  what `read` takes.
- `standsAlone(root, read)` says whether one record stands by itself:
  its community, its signature, and for an admission the founder; it
  gives the record's id. Where the signature could not be verified at
  all, the fault is `unchecked`: nothing is known of the record. `relate(standing)` says how the records that
  stand by themselves stand to each other; synchronous, a function of the
  set. Two records with the same signing device and content are one
  statement; an admission may be said by several records (`admits`), a
  statement by several (`records`), and `acts` lists every act of a
  device with its statements.
- `judge(root, records)` reads, checks each record by itself and relates
  them: a pure function of the set, the same records
  in any order give each the same verdict. `valid`; `held` (its parent is
  not in the set, or it is of another version of the profile);
  `conflict` (two admissions of one device id or key, two grounded
  statements of one device for one act, or two for one document whichever admitted
  devices signed them: neither has an effect); `invalid` with its reason
  (`malformed`, `oversize`, `other-group`, `signature`,
  `not-the-founder`, `unbound-writer`). A rendering whose signature does
  not hold takes nothing from one of the same id that stands. Nothing is
  remembered between calls: the whole stock goes in every time.

The holder keeps the own devices' records in its state (`state.own`,
codec 13 on; codec 14 holds records of both versions): the records as they came, the original envelopes, the
counterpart's verified acknowledgements of documents the holder has no
outbox item of, as facts, and the digests of the outbox items adopted
before codec 13 (`legacy`). Nothing derived from the stock is stored.

- `takeOwn({records, envelopes}, {when})` (`own.take`, not human) takes
  records and envelopes in any order and any number of times. Each is
  read once; a record is kept where it stands by itself, a record of
  another version of the profile is kept apart, unchecked, and grounds
  nothing. The root is the holder's own personal community (refused
  `no-community` without one). `detail` says what became of each thing
  handed in (`kept`, `duplicate`, `invalid` with its reason, `full` with
  the limit).
- Every `takeOwn`, one with nothing handed in too, first reads what the
  stock kept unchecked and this library reads (a record of 0.2 a holder
  of 0.50.0 kept): a record goes into the stock under its id, unchanged,
  of the time of that act; what is no record leaves the stock; at a limit
  or where the check could not run the piece stays. `detail.reread`
  (`RereadOutcome`) says what became of each. A record read again counts
  from the time it was checked: an acknowledgement that waits for its
  sent record stays where the holder takes a checked record naming it
  within the wait, and a piece kept unchecked extends nothing.
- A message another device of the person sent has no outbox item in this
  holder: the holder transports nothing of it, gives nothing up, and
  `resume`, `pendingTransport` and `report` do not know it. What the
  stock says of it is derived each time it is asked, from the stock and
  the channels the holder holds at that moment: the stock binds a
  document to one sent record of an admitted device, with its thread, own
  receive key id, counterpart key, envelope, contact and lifetime, where
  the envelope is in the stock and the channel is one the holder holds
  for the contact.
- The acknowledgement: where the outbox holds an item under the
  acknowledged digest, that item decides alone. Where it holds none and
  the stock holds an admission of a device, a MAC-form acknowledgement is
  judged against the arrival tuple (issuer the tuple's counterpart
  anchor, MAC under the channel key of the arrival key and the tuple's
  counterpart key), whether or not a sent record names its document yet.
  Before the stock holds an admission the holder receives as one without
  other devices.
- The fact kept of it is what it was judged on and nothing else:
  `{ ref, threadId, rkid, issuer, keyAgreement, at }` (the document, the
  thread, the own receive key id it arrived on, the issuer, the tuple's
  counterpart key, and the time of the last acknowledgement judged on
  exactly that), kept under those five. Two acknowledgements judged on
  the same are one fact, whichever came first; the acknowledgement
  document is not kept. The fact is kept in the commit that completes
  the receive; where it cannot be kept the receive answers
  `failed(rate-limited)` and nothing completes.
- `ACK_LIMITS` (`{ waiting, perDocument, waitMs }`), each of one own
  receive key id, so that what one counterpart acknowledges takes no room
  of another's: a fact counts while a sent record of the stock names its
  document on the channel it arrived on, the record taken no later than
  30 days after the fact; named by none, it waits 30 days and then goes
  (`tick`). Eight facts wait per channel; eight are kept per document a
  record names on that channel.
- `OWN_LIMITS` bounds the stock: records, records of another version,
  sent records whose admission is not in the stock (`pending`),
  envelopes, envelopes no sent record names (`loose`), the bytes of
  records and envelopes, and the pieces of one call (refused
  `own-too-many`). A piece over a limit is not kept and says so; the
  sender keeps its copy. Nothing is dropped to make room.
- `ownSent()` reads what the stock says of the messages the devices
  sent: one row per act of a device (`device`, `act`), how the act stands
  (`stands`: `assigned`, `waiting`, `contradicted`, `without-ground`),
  the document of its assigned statement and its lifetime as the sending
  device set it (`contactId`, `digest`, `expiresAt`; absent where no
  statement is assigned to the act), whether that statement's envelope
  is there, whether the stock binds the document to the act on
  a channel the holder holds (`bound`), whether the counterpart
  acknowledged the document on the thread and channel of that binding
  (`acknowledged`), and under `statements` each statement made of the act
  with its records (`id`, `v`, `parent`, how each stands by itself); the
  admitted devices with the records of each admission (`admits`); the
  documents adopted before codec 13 with the status of their outbox item
  while it stands (`legacy`); and how many pieces are kept unchecked
  (`unread`, by version `unreadVersions`).
- Event `own.assignment` (`device`, `act`, `digest` where the row has
  one, `stands`, `bound`, `acknowledged`): what a commit changed for one
  act of a device, said by every act or receive that
  changes the stock, the contacts or the relationships (taking pieces, an
  acknowledgement, a merge, a departure) or the outbox as the transition
  leaves it (a delivery, a retention). Each can change back. A record that
  says again what another said changes nothing and says nothing. A
  journal of codec 13 holds the form of that codec (`digest`, `record`),
  which stays readable, `replay` included.

What is equal whatever the order in which the same pieces and the same
acknowledgements arrive, within the limits and the 30 days: the stock,
the facts but for their times, and everything `ownSent()` answers, also
across a change of the contacts in between. Events already given and
times are not. Stated limits: an acknowledgement that arrives before the
stock holds any admission is refused; one that arrives when its channel
is gone (the contact left) is refused, while one that came before stays
a fact; and a document this holder sent itself that a sent record of
another device also claims is acknowledged through its own outbox item,
which the view counts while that item stands. While the holder
still knows an acknowledgement by its digest (its effect-cache entry), the
same one again is a duplicate: it is not judged again and changes no fact.
Once that entry is retained, it completes again when it comes again, as
the same fact of the later time. With one seed on
every device, every device can derive every device key and the
founder's: a signature here attributes a record to a device and binds
its fields to each other, and proves no exclusive possession.

## The login's building blocks (experimental)

`@real-life/trust-protocol/login` holds the building blocks of the wallet
side of a login in which the person answers a service with a DID log of
their own per service (`did:vh` as a trial), shaped after SIOPv2. On the
holder the whole exchange is built: opening a request, confirming it with
the person's identifier, declining it (below, "The login on the holder").
Each function here takes what it needs as arguments, the time
included, and keeps nothing between calls. The entry point is experimental
and may change in any release.

- **The compact JWS, EdDSA only.** `jwsSignWith(header, payload, sign)`
  signs through a capability over raw bytes and sets `alg` to `EdDSA`
  itself; the JSON texts are `JSON.stringify` of the input, in the order
  given. `jwsRead(compact)` checks the form without the signature: three
  parts of canonical base64url without padding, header and payload JSON
  objects with no member named twice, `alg` exactly `EdDSA`, no `crit`, a
  64-byte signature, at most 256 KiB. `jwsVerify(compact, publicKey, subtle?)` adds
  the signature against a 32-byte Ed25519 key, `edVerify` is the raw check.
  None of the three readers throws.
- **The verified service.** `locate(did)` turns a did:webvh into the HTTPS
  location of its log. `verifyService(did, logText, now, subtle?)` verifies that log
  (`verify` of `./did-log`) as the log of exactly that DID and, only for a
  log it takes, issues a `VerifiedService`: an empty frozen object.
  `serviceOf(handle)` reads what it stands for (DID, SCID, origin, log URL,
  number of entries, head, deactivated, the keys of the head's
  `authentication` relation, none when deactivated) and throws for anything
  else: an object built by hand, a structured clone, a proxy, a handle of a
  second copy of the library.
- **The request.** `readLink(link, appLink)` reads the outer link: exactly
  `appLink`, `#` and a fragment with exactly `client_id`
  (`decentralized_identifier:` and a did:webvh) and `request_uri` (https,
  no credentials, on the DID's origin), each once and not empty; any other
  parameter, a request by value among them, is refused, and nothing is
  fetched. `checkRequestObject(jwt, { clientId, service, nowS, subtle? })` checks a
  Request Object against a `VerifiedService`: the form of `jwsRead`, `typ`
  `oauth-authz-req+jwt`, `kid` the id of the one `authentication` key the
  service's head names, `<DID>#key-1` (a head with another key, or with a second
  entry in `authentication` of whatever kind, is refused), the signature, then every claim of the profile, the window, and
  `redirect_uri` on the service's origin. The DID, origin and keys come
  from the service, never from the caller. `checkWindow` and `windowHolds`
  are the one rule for the window (`exp` later than `iat` and at most 300 s
  after it, half-open, `exp` excluded, 60 s of skew),
  `subjectSupported(claims, method)` says whether the service takes the
  wallet's DID method, `onOrigin(origin, uri)` is the one origin rule.
  None of them throws for anything from outside.
- **The transport.** `limitedTransport(send)` wraps a way to send with the
  profile's rules for every exchange: https only, no credentials, no IP
  literal as host, a redirect that `send` reports not followed, the body
  read as a stream up to the size cap the caller names for the exchange
  (`LOGIN_LIMITS` has the profile's values), and a deadline: at it the
  caller has its answer, an open stream is told to stop, and whatever
  `send` hands over afterwards is dropped unread. What a way to send does
  on its own after that is not in the wrapper's hands. `fetchSend(fetch)` is the platform's
  `fetch` as such a way (`redirect: 'manual'`, no credentials, no cache, no
  referrer). Not promised: that the service's name resolves to a globally
  reachable address; that needs a fetch that checks the resolved address,
  which lies outside the library.
- **The keys of the login identifier.** `KeyProvider.loginLogKey(service,
  subjectMethod, role, index)` derives them only for a `VerifiedService`
  that is not deactivated: in `seedKeys` from a secret
  `HKDF-SHA-256(root, "rltp/v1/x-login-log/")`, each key under
  `keyContext` (the JCS of the service's method and SCID, the person's
  method, the role and the counter). This lies outside the label register
  of Identity §6.1 (D8 in `DEVIATIONS.md`). The result fits `create` of
  `./did-log` and `jwsSignWith`.

```ts
import { verifyService, jwsSignWith } from '@real-life/trust-protocol/login'
import { seedKeys } from '@real-life/trust-protocol'

declare const root: Uint8Array, serviceDid: string, serviceLog: string
const keys = seedKeys(root)
const checked = await verifyService(serviceDid, serviceLog, new Date())
if (checked.ok && !checked.deactivated && keys.loginLogKey) {
  const auth = await keys.loginLogKey(checked.service, 'did:vh', 'auth', 0)
  const token = await jwsSignWith({ typ: 'JWT' }, { aud: serviceDid }, auth.sign)
}
```

## The login on the holder (experimental)

A holder built with `login: { transport, now, appLink }` has `holder.login`:
`transport` is a `Transport` (in an app `limitedTransport(fetchSend())`),
`now` the clock, which must be one time base with the `when` of the other
calls, `appLink` the wallet's address a login link starts with.

- `login.open(link)` reads the link, fetches the service's log and verifies
  it, holds it against the head kept for a service the person logged into,
  fetches the Request Object (status 200, served as
  `application/oauth-authz-req+jwt`) and checks it. It answers a frozen
  handle to show (`host`, the `name` the service gives itself, `expiresAt`,
  and under `profile` the name and the picture of the own profile that a
  confirmation gives the service) or a refusal with its reason; nothing in it throws for what a service or
  a link says. It writes nothing, with one exception: a service the person
  logged into whose log is now deactivated is kept as deactivated. It
  sends nothing. A service that takes none of the wallet's DID methods is
  refused locally; no error response goes out without the person.
- `login.confirm(request, give?)` decides the attempt with yes. The first
  confirmation at a service writes the person's identifier toward it (a
  did:vh log under keys of `KeyProvider.loginLogKey`) and keeps it with the
  service, in the commit of the act; every later one signs under the
  identifier kept. After the commit one POST goes to the checked
  `redirect_uri`: an ID token under the head of that identifier's log
  (`kid` `<DID>?versionId=<head>#key-1`, `aud` the service's `client_id`,
  its `nonce`, valid for 300 s), the `state`, and the log as JSON Lines
  (`did_log`). Name and picture are taken from the own profile, never from
  the caller, and given unless `give` turns one off
  (`{ name: false, picture: false }`); the picture only as an embedded
  image (`data:image/(webp|png|jpeg);base64,...`, base64 that decodes;
  anything else is left out). A confirmation holds for
  the name and the picture the handle showed: where one that would be
  given has changed since, it is refused with `profile-changed`, nothing
  is written or sent, and the app opens the request again. Without
  `loginLogKey` at the key provider it is refused with `keys-missing`.
- `login.cancel(request)` decides the attempt with no: one commit, then
  `user_cancelled` to the checked `redirect_uri`, started by the engine in
  the branch of that commit and only within the request's window.
- An attempt is what the service calls one (its `state` under the SCID of
  its verified log), and it is decided once per store: the decision is
  kept in the act journal, in the commit of the act, whichever it is:
  another decision about a decided attempt is refused (`request-decided`).
  The same decision again answers `decided: 'before'` and sends nothing; `open` does not show
  a decided attempt again (`request-decided`), also after a restart and a
  new scan, where `open` gets that far (a service that cannot be reached
  or a request that has run out is refused for that). The key in the
  journal is a hash of the SCID and the `state`. Act ids that begin with
  `gated:` are the engine's: an act of the app under one is refused with
  `actid-reserved`.
- From `open` to the POST one rule says whether a checked request may be
  acted on at a time: the window of its claims, and the time from which the
  service's verified log holds (`ServiceFacts.validFrom`). A clock set back
  behind either opens nothing. A confirmation stands under the window of
  its token as well.
- The answer keeps four things apart: refused (nothing written, nothing
  sent); decided, by this call or before; whether the transport's `post`
  was called; and the service's reply, of which only the status, a return
  address on the service's own origin and its verdict on the person's log
  are handed on. A transport error after `started` means the service's
  confirmation is missing, not that the decision failed. A commit of
  unknown outcome throws: that call sent nothing, and the next `open` of
  the same code says whether the attempt is decided, where the service can
  be reached and the request has not run out.
- `holder.logins()` lists the services the person logged into.

One opening per store at a time is the app's to keep, as for the hand-over.

## The service's side of a login (experimental)

`@real-life/trust-protocol/login-service` holds building blocks for the
side that asks a person to log in and checks the answer, the verifier
that decides whether a login is admitted, the service's own identifier,
and the attempts of a service, from a browser's start to the admitted
login in that browser's hands. The entry point is
experimental and may change in any release.

- **What a service writes.** `windowFrom(nowMs)` makes the window of an
  attempt (300 s from the second of the moment). `signRequestObject({
  service, redirectUri, nonce, state, window, subjectSyntaxTypes,
  clientName?, sign })` writes the Request Object and signs it through a
  capability; `service` is the `VerifiedService` of the service's own DID
  log, from which the `client_id` and the `kid` (`<DID>#key-1`) come.
  `loginLink(appLink, clientId, requestUri)` writes the outer link. Each
  checks its result with the function the wallet side reads it by
  (`checkRequestObject`, `readLink`) and throws instead of handing out
  what that refuses.
- **What a service reads.** A person's log is verified with `verify` of
  `./did-log` under the profile `vh`. `checkIdToken(token, { did, head,
  audience, nonce })` then checks the token against the head of that log:
  `typ` `JWT`, `kid` `<DID>?versionId=<head>#key-1`, exactly one key for the
  login at the head, the signature, `iss` and `sub` the DID, `aud` the
  service's whole `client_id`, the nonce, `exp` exactly 300 s after `iat`,
  and the claims canonical JSON of at most 32 levels (so that what is
  handed on can be kept).
  It answers the token's window and its claims, or a reason, and never
  throws for what a token says. It reads no clock: `tokenWindowHolds(t,
  nowMs)` is the rule for the time, to be asked in the one step that
  admits a login.
- **Name and picture.** `readProfileClaims(claims)` takes them out of a
  checked token by the rule the wallet gives them by (`givenOf`): the name
  as text of at most 64 code points; the picture as
  `data:image/(webp|png|jpeg);base64,...` of at most 100 000 characters,
  base64 that decodes, whose bytes are a single still picture of the kind
  named, with every dimension its header declares within 1024 x 1024.
  What does not fit is left out and the login stands. A service puts the
  name out as text only and the picture as a picture only, and finds an
  account by the verified `sub`, never by either.
- **Who may read which answer.** `loginResponseHeaders(kind, origin,
  walletOrigins)` gives the headers for the three answers a wallet reads
  across origins: the DID log and the Request Object for every origin, the
  answer to the POST only for the origin of a wallet the service supports,
  varying by `Origin`; the Request Object and that answer are not stored.
  `LOGIN_SERVICE_LIMITS` names the longest body a service takes and how
  long it reads one. The library runs no server: the service's HTTP part
  sets these, and a test there holds them.
- **The store.** What a service keeps for logins (the state of each
  person's identifier, each nonce) are rows of JSON under text keys in a
  `LoginStore`. An adapter has one task, `transact(keys, change)`: run
  `change` in one transaction over the rows named and write what it
  returns. Two transactions that share a row run one after the other (also
  for a row that does not exist yet, and across connections), a store that
  runs `change` again writes what the run it commits returned, the rows
  land together or not at all, and a transaction ends written, `failed`
  or `unknown` (`LoginStoreError`). The adapter is handed no clock and no
  result: the library reads the clock and decides inside the transaction,
  in every run. `memoryLoginStock()` is a stock in memory. A service on a
  database writes its own adapter and holds it to the contract with
  `loginStoreContract` of `./testing`, which runs transactions on two
  connections; a conflict inside the database and a connection lost in the
  middle of a commit it tests against the database itself.
- **The verifier.** `createVerifier({ profile, audience, now, store,
  random })` gives `issueNonce()`, `login({ log, token, nonce })` and
  `holding(did)`, `sweep()`. A login is checked without state (the log with
  `verify`, the token with `checkIdToken`), then decided in one step over
  the row of the DID and the row of the nonce, at the time of that step.
  The answer is `ok` (first contact, same head, or continued; with the
  token's claims), `stale` (a log shorter than the one kept; the answer
  names the head kept), `contested`, `invalid` or `unsupported`. Keeping
  and admitting are apart: a verified continuation, a fork and a
  deactivation are kept whatever the token says, and the nonce is spent
  only with an admitted login, so a refused answer uses up nothing. At a
  first contact a log is kept only with an admitted login; for an
  identifier the service never admitted nothing is kept, a deactivation
  neither. Every answer whose log has at most 262 144 characters of JSON
  (`IDENTIFIER_LOG_MAX`; characters, not the bytes of an HTTP body) is
  verified before the step:
  how many answers a sender may make a service verify is the service's to
  bound, in front of the verifier.
  `sweep()` removes this verifier's own nonces that have run out, by its
  own clock; the service calls it.
  An identifier with two valid continuations is contested for
  good: no login for it is admitted, its owner's neither, and its row must
  not be deleted (one of the branches would come back as a first contact);
  the account moves to a new identifier. The rows of a verifier stand
  under its audience, so services with distinct audiences may share one
  stock of rows and none sees a nonce or an identifier of another (two
  verifiers of one audience are one service and share its rows). It still keeps what continues the
  log kept (a deactivation of that branch, for one), and of the other
  branches up to four as evidence, one place per branch.
- **The service's own identifier.** `createLoginService({ did, keys, now,
  store, profile, random, appLink })` keeps the did:webvh log a service logs people in under in one
  row of the same store (`login/<client_id>/self`; no sweep removes it).
  The DID is given, not made: the operator writes the first entry once
  with `create` of `./did-log` and hands it to `open({ log })`, which
  installs it where no log is kept. Later the log kept holds: every
  instance on the store opens with `open()`, and a log handed in must be
  the one kept or a beginning of it. `keys` answers the signing
  capabilities of the service by number, `update(n)` and `auth(n)`; the
  head of a log with index n names `auth(n)` as its one login key and
  `update(n)` as its update key, and commits to `update(n + 1)`. `open`
  holds the keys against the head and throws where they differ, and signs
  nothing. The first entry has index 0 and every key change adds one. A
  log opened on an empty store (an export, a restore) is continued with
  the same keys as in the store it came from: `open` finds the index from
  the keys, and where the head fits more than one number (a provider
  whose keys repeat) it installs nothing and throws. A
  head that is not deactivated is taken only where the service can use
  it: its one login key is `<DID>#key-1`, the key a wallet reads a request
  by, and its document has one verification method, the only entry of
  `authentication`. `didLog()` answers the log as it is served at the did:webvh
  location (JSON Lines), or null. `rotateKey()` and `deactivate()` answer
  `published` (with the new head), `deactivated`, `moved`, `early` or
  `full`:
  a change is built on a reading of the row and published in one step that
  holds the row against that reading, so of two changes built on one head
  one is kept and the other is not published (`moved`), and the log never
  goes back and never forks, whatever several instances do. A new head is
  published only where it verifies at the time of that step, and a
  signature is refused where the clock, asked as the key is about to sign,
  is behind the entries of the change (both `early`; a later call
  succeeds once the clock has caught up). What is kept is what a wallet
  fetches: a log is installed or published only within the 262 144 bytes
  a wallet reads of a service's log, and one that is not deactivated only
  with room left for its deactivation; a key change that would leave no
  such room answers `full`, and the service can still deactivate. Within one
  instance the three calls run one after the other, so an instance that
  has published the deactivation calls nothing of the keys any more; a key
  that never answers holds up the calls after it, and there is no time
  limit. Across instances that order does not reach: an instance that
  read the head before another one deactivated may still sign, and what it
  signed is not published. Whoever needs the strong form makes the changes
  at the one instance that signs. A deactivated service is an end state:
  `open` and `didLog` work, the two changes answer `deactivated`.
- **The start of an attempt.** `profile` is the method of the persons'
  identifiers (`vh` of `./did-log`), `random` the service's source of
  fresh bytes, `appLink` the wallet's address; `name`, `paths`
  (`LOGIN_PATHS` when absent: `/login/response` and `/login/request/` on
  the origin of the service's DID) and `limit` are optional.
  `start(mode, { binding? })`, with `mode` `cross-device` or
  `same-device`, answers `started` with what the browser shows (`link`),
  the names of the attempt (`attempt` for the browser, `state` for the
  answer), `requestUri` and `expiresAt`; or `full`, `deactivated`,
  `invalid`, `unsettled`. An attempt is one signed request with its own
  `state`, nonce, request id and attempt id, kept as four rows written in
  one step or not at all. What makes it this attempt is its serial,
  counted in the store with the reservation of its start; every id is
  made from 16 fresh bytes and that serial together (their SHA-256, cut
  to 16 bytes). Whatever the random source or the clock do, the ids of
  two attempts differ, as hashes of different inputs do: an old address,
  link or token names its own attempt or nothing. That no one can guess
  an id rests on the random source. The nonce is owned by `attempt/<serial>`, and a later step
  acts on a row only where it carries that serial. `binding` (at most 128 characters: what the
  service ties the attempt to, a value of the browser's cookie, say) is
  kept with it. For any number of instances on one store, the step that
  created an attempt held the very log its request was signed under, at
  a time that log verifies at and the window holds at. Within one
  instance a start never runs beside a key change, the deactivation, an
  opening or a sweep (starts run beside each other), and the clock is
  asked again as the last thing a start does: at that reading the window
  holds, the log verifies, and the attempt is there. An attempt created too late for that is closed, and the start
  tries again with fresh ids, a fresh window and a new signature, at most
  three rounds (`unsettled` after that). Across instances a link may go
  out shortly after another instance changed the key or deactivated (the
  wallet reads a request by the key of the head it fetches, and declines
  where that key changed), and instances on one store share one time: an
  instance whose clock is ahead sweeps attempts another still holds open.
  The starts are bounded (`limit`, 10 000 when absent) by a reservation
  before anything is signed: for a clock that does not go back, and
  instances made with one `limit`, at most `limit` reservations in any
  300 s. A reservation counts for up to 330 s whatever became of its
  start, so this is a bound on starts, not a count of open attempts; what
  a clock that was ahead counted in later slices does not lock the
  service once it is set back.
  `paths.request` ends in `/`, and the request id is the last segment of
  `requestUri`; addresses a wallet could not use, and a service whose
  request would not fit into what a wallet fetches, are refused when the
  service is made. A step whose
  end is not known rejects, and `start` does not repeat it: a new start
  is a new attempt. `requestObject(requestId)` answers the signed request
  while its attempt is open, else null: the rows and the clock are asked
  together, in one step that writes nothing
  (the HTTP part serves it at `requestUri` with
  `loginResponseHeaders('request', …)`); whatever is asked for, nothing
  is written. `sweep()` removes the service's rows that have run out.
- **The answer, and giving up.** An attempt is open while it is neither
  closed nor admitted and its window holds; that is one rule, asked with
  the time of a step by everything that depends on it (the fetch of the
  request among it: an admitted attempt's request is served no more).
  `receive({ state, id_token, did_log, error })` takes the fields the
  wallet posted, each as it came, and answers `admitted` (with `mode`,
  and on the same device the `code` the wallet's browser returns with),
  `acknowledged` (an error answer for an open attempt; `user_cancelled`
  is noted at an attempt of the other device), `refused` (with
  `didLogResult` `stale`, `contested`, `invalid` or `unsupported` where it
  was the log that was judged so, and `heldVersionId` with `stale`),
  `closed` (the attempt is not open), `unknown` (the state names no
  attempt) or `misdirected` (this instance was made for another method
  than the request named). An attempt is answered under the method its
  request named:
  the profile's `did`, `method`, `family` and parameter names are taken
  once when the service is made (its `syntax` check stays the caller's
  function, called on the caller's object), and an instance made for
  another method answers `misdirected` and judges nothing of the attempt,
  open or not. Only a login the verifier admits ends an attempt: in the
  verifier's one step, which spends the nonce, the attempt is marked
  admitted with the identifier, its head, and name and picture where the
  token gives them by the rule of `givenOf`; on the same device the code
  is made in that step and can be redeemed for 60 s. Whether the attempt
  is open is asked in that step before anything is judged, so an answer
  for an attempt that is not open is judged, kept and spent nowhere, and
  a state that names no attempt ends at the first read: nothing a
  stranger sends is verified. The profile knows two answers and no
  third: an error answer is a code and nothing beside it, and an `error`
  beside a token or a log, or an `error` that is no text or empty, is
  `refused` before anything is read. A refused answer leaves the attempt
  and its
  nonce open; the verifier may still keep a verified continuation, a fork
  or a deactivation of an identifier it holds. `forget(attempt, {
  binding })` closes an attempt for the browser that began it, with the
  binding it began it with (an attempt begun without one is closed by
  its attempt id alone), and answers `forgotten`, `refused` or `unknown`:
  from that step on nothing is admitted for it, its request is not
  served, and a login that was admitted and not yet handed out never is.
  Which of a closing and an admission comes first is the order of their
  steps. A step whose end is not known rejects and is not repeated: an
  answer sent again finds the attempt as the store holds it, and on the
  same device, where the code went with the lost answer, the person
  starts again.
- **On the wire.** `receiveForm(body)` is `receive` with the wire before
  and behind it: `body` is the body of the POST as it arrived (text,
  `application/x-www-form-urlencoded`), read once by `readAnswerForm`
  (each of `state`, `id_token`, `did_log`, `error` at most once; other
  fields are decoded and left out), and the answer is `{ status, body }` with the JSON
  body the wallet side reads: 200 with `{}`, or on the same device with
  `redirect_uri`, the way back `<origin><paths.return>?response_code=<code>`;
  400 with `error: invalid_request`, an `error_description` of at most
  200 characters, `did_log_result` where the log was judged and
  `held_version_id` with `stale` alone. An attempt that is not open, a
  state that names none and an instance made for another method are
  answered alike, in status and body: which of the three it was is not
  said. The library runs
  no server. What stays with the HTTP part of a service: reading the body
  within `LOGIN_SERVICE_LIMITS` (bytes counted while they are read, the
  read ended after its time), turning those bytes into text and refusing
  what is no UTF-8 there, the media type of the form, `Content-Type:
  application/json` and the headers of `loginResponseHeaders` on every
  answer of an endpoint (an error answer too), a binding per attempt from
  the browser that began it on both ways (given to `start`, `collect`,
  `redeem` and `forget`), and the session: only a `login` makes one;
  `pending` asks again; `refused` and `unknown` look alike to a browser
  and use nothing up; `blocked` and `gone` start anew.
- **Handing over.** `collect(attempt, { binding })` is what the browser
  that waits on another device asks, `redeem(attempt, code, { binding })`
  what the browser on the same device returns with. Both answer `login`
  with `did`, `versionId` (the head the login was admitted under) and
  `name` and `picture` where the person gave them: a service makes its
  session from that, and from nothing else. `collect` answers `pending`
  while nothing is admitted and the attempt is open (with `notice:
  'user_cancelled'` where the person declined in the wallet). A login is
  handed out at most once per attempt, in one step that marks the attempt
  handed and keeps only the identifier, its head and the time. That step
  asks with its own time: the attempt is neither closed nor handed; the
  time holds, half-open: from the moment of the admission (included) to
  300 s after it (excluded), 60 s for the code; and the identifier still stands for the verifier (a log with
  the admitted head in it, neither deactivated nor contested). Where it
  does not stand the answer is `blocked`, and the attempt is used up: a
  login refused for its identifier is not handed out later. `gone` says
  there is nothing to hand out at that moment (given up, handed out
  before, outside its time). Only the call that is entitled changes
  anything: an id or a code that is not the attempt's and another way
  than the attempt's answer `unknown`, another binding `refused`, and the
  login stays for the browser that began the attempt. An attempt begun
  without a binding is picked up by whoever holds its id (and its code):
  a service that binds attempts to a browser gives `start` a binding. A
  step whose end is not known may have used a login up without anyone
  holding it; the person logs in again.

## The modules and the rules they implement

Bare four-digit numbers are RLTP-TRU rules; the other layers name theirs.

| Module | Specification | Rules |
|---|---|---|
| `core` | all layers | the canonical form: JCS (RFC 8785), multibase, digest equality over decoded bytes, whole-second timestamps, calendar validity, the JSON-Schema subset validator |
| `jws`, `login/service`, `login/keys` | none (experimental; the login profile `x-anmeldung-log/1` is not a specification text yet) | the compact JWS with EdDSA only (RFC 7515, RFC 8037): one header rule for reading and writing, base64url in its one spelling, no member named twice, at most 256 KiB; the service of a login: `locate` (did:webvh 1.0, The DID to HTTPS Transformation) and `verifyService`, the one issuer of a `VerifiedService`; the keys of the person's login identifier toward a verified service (`KeyProvider.loginLogKey`, DEVIATIONS D8) |
| `login/profile`, `login/transport` | none (experimental, as above) | the outer link (`readLink`: exactly `client_id` and `request_uri`, RFC 9101 5.2; OpenID4VP 1.0 Client Identifier Prefixes), the Request Object against a `VerifiedService` (`checkRequestObject`: `typ` and `kid` after OpenID4VP 1.0, `aud` and the claims after SIOPv2, no `request` or `request_uri` inside, RFC 9101 4), the one window rule (`checkWindow`, RFC 7519 4.1.4), `subjectSupported` (SIOPv2 `subject_syntax_types_supported`), the one origin rule (`onOrigin`); the limits of every exchange (`limitedTransport`) and the platform's `fetch` as its way to send (`fetchSend`) |
| `login/holder` | none (experimental, as above) | the login on the holder: `open` (two fetches, the checks of `login/profile` and `login/state`, the handle), the attempt and its decision in the act journal, the gated acts `login.confirm` (the person's identifier, the ID token, name and picture by `profileGiven`), `login.cancel` and `login.deactivated`, `readReply`, the view `logins()` |
| `login/issue`, `login/token`, `login/given`, `login/http` | none (experimental, as above) | the service's side: `windowFrom`, `signRequestObject` and `loginLink`, each with the wallet side's reader as its postcondition; `checkIdToken` (the token against a verified head, without the time) and `tokenWindowHolds`; the one rule for a name and a picture that go with a login (`givenOf`: the form of a picture, its content as a single still picture of the kind named, read from the header of a JPEG, a WebP or a PNG, and its size), which `profileGiven` of the holder and `readProfileClaims` both decide by; `loginResponseHeaders` (CORS and caching of the three answers a wallet reads) |
| `record-store`, `record-store-memory`, `record-store-contract` | none (experimental) | `RecordStore` (rows under text keys behind one head with the compare-and-swap: one fresh token per commit, the token before `exists`, all or nothing, three ends, copies before the first wait, one complete stock per read, the legacy stock and its move, the lock, a damaged stock) with the checks of a request, the reference `InMemoryRecordStore` and the suite `recordStoreContract` |
| `rows` | none (experimental) | the entry `./rows`: a holder over a `RecordStore` in the logical rows test format, the move of a one-value stock into it and the clearing of a move whose mover has ended |
| `login/store`, `login/store-contract`, `login/verifier` | none (experimental, as above) | `LoginStore` (a transaction over named rows: ordered per row, the last run written, all or nothing, three ends) with `memoryLoginStock` and the suite `loginStoreContract`; `step`, which reads the clock and decides inside that transaction; the verifier of a service: one copy of each identifier's log (did:vh, Applying Peer-to-Peer Updates: same, continued, stale, a fork kept as evidence and contested for good), a login admitted in one step that spends its nonce |
| `login/self` | none (experimental, as above) | the service's own did:webvh log in one row of its store: installed once from the log the operator wrote, continued by a key change or the deactivation (did:webvh 1.0, Update, Deactivate, under pre-rotation) in a step that holds the row against the head the change was built on; the keys held against the head before anything signs; the calls of one instance in one order |
| `login/attempts` | none (experimental, as above) | the attempts of a service: a reservation (the starts of 300 s in slices of 30 s, one row, and the serial of every attempt), a Request Object signed under the head read (`signRequestObject`, SIOPv2, OpenID4VP 1.0 Client Identifier Prefixes), four rows in a step that holds the service's log against that reading and the window against its time; `requestObject` (RFC 9101 5.2: the request behind `request_uri`); `receive` and `receiveForm` (OpenID4VP 1.0 Response Mode `direct_post`: the answer and the error answer, read off the form and answered as the JSON the wallet reads; the login decided in the verifier's step with the attempt's rows in it) and `forget`; one rule for an attempt that is open; `collect` and `redeem` (the admitted login handed out once, in a step that asks the verifier whether the identifier still stands) |
| `login/state` | none (experimental, as above) | the rules of `HolderState.logins` (codec 7): `relate` and `refusal` (a verified service log against the head held), `goesOn` (a new state of the slice after an old one), `violations` (one state), and the only two changes, `admit` (the person confirms the first login at a service) and `advance` (a verified log moves the head held, or marks it deactivated); `login/holder` calls all three from its gated acts; no entry point exports them |
| `crypto` | primitives | HKDF, key pairs, did:key and multikey, X25519, the `eddsa-jcs-2022` Data Integrity proof: `diSign` signs for `assertionMethod`, `diVerify` reads `assertionMethod` and `authentication` (`PROOF_PURPOSES_READ`; Delivery DO-10) |
| `identity` | Identity 0.55 §6.1, §6.2, §5.4, §5.5 | context derivation under the closed label registry: `group/<digest>` and its generations, `pair/…`, `persona/…`, `device/<n>/<c>`; the name pipeline pinned to Unicode 15.0 |
| `identity-state` | Identity §2, §5.4, §5.5 | the label register with monotone sets, device names and revocation marks, the community anchor's rotation as a procedure over the Log port (register before log before duties) |
| `encounter`, `encounter/ceremony` | Encounter 0.32 §4–§7 | `encounter-scan@0.25`: challenges and their aging latch (5.3), the enactment record (5.5), the 5.6 acceptance in its order, both paths of 5.8, `encounter-bundle/0.1` and `encounter-credential-delivery/0.1` with signed acks, the confirm prompt |
| `sharedConnect` | draft: tf#1034 (three steps, 8 Nov 2026), vti#86; definition `interop/ceremonies/shared-connect.ceremony.json` | the shared connection ceremony across apps on `vrc/relationships/propose` (0.2 and 0.1 read; the answer in the version of the proposal; a responder proposes in `FlowOptions.proposeVersion`, 0.1 by default; a decline is the 0.2 response `accept: false` or the 0.1 `declined` error; a proposal on a spent handle is answered with a decline) and `issue/0.1`: the messaging identity as did:peer:2 or long-form did:peer:4 (`peer2Of`, `peer4Of`, `parsePeer`, `sameVid`), the trigger link (`sharedConnectLink`, `readSharedConnectLink`, async; `compactLink`, the same invitation without the card), the six documents of the three steps, `checkPropose` / `checkAccept` / `checkIssue` / `checkReceipt` (digests compared over bytes), the credential citing the propose (DTG Trust Task Context Binding), this side's X25519 key as a card signed under the pair anchor in the issue step's `ext["org.real-life.rltp"].card` (`issueCard`, `cardOfIssue`), the offline back-code (`backCodeOf`, `readBackCode`), the same card in a code shown in person (the link's `card`, the back-code's); complete live run against Keyring's scanner on 8 Nov 2026 |
| `sharedConnectFlow` | the same ceremony | the enactment as a step machine per role (`Inviter`, `Responder`): documents in, documents and events out, held and redelivered documents, the person's accept/decline, a decline or the counterpart's error as the end, `snapshot()` / `outbox()` for a restart; what the holder module and the CLIs run on |
| `sharedConnectCarriage` | the same ceremony | what a transport adapter asks before it acts on a frame (`CarriageGate`, one per enactment and role): one counterpart (the responder's from the link; the inviter's pinned by `took(peer, result)` from the flow machine's `proposed` event), taken at any time; anyone else a first contact, taken by the inviter while the link is live (`_exp` plus the clock tolerance); `sender(vid)` reads the sender a frame names (did:peer:2, a did:peer:4 long form, a short form against the counterpart's or a first contact's long form, these kept provisionally, at most `CARRIAGE_HELD_MAX`, least recently used out); `opened(peer, kind)` decides at one reading of the clock; `now()` the enactment's one clock; `counterpart()`; never throws on a frame's input |
| `shared-connect-holder` | the same ceremony; design (d) of 9 Nov 2026 | the ceremony as holder acts: `sharedconnect.show` (the inviter's link under a fresh `pair/…` label and a fresh 16-byte handle), `sharedconnect.propose` (the responder reads a link), both with `assertion: false` for the messaging identity without the `.A` segment (default: with it), `show` with `card: false` for a code shown in person without this side's card (about a third shorter; its scanner then has no back-code, `no-card`) and with an optional carrier offer as `show` and `scan` take it (the nonce in the register, the hints as the act fixed them in this side's card of the issue step, so the opened relationship is carried; `sharedConnect()` names the nonce per enactment, which stays in the register when no relationship comes of it), `sharedconnect.receive` (a document the carrier delivered, with its TSP sender); without a carrier `sharedconnect.back` (the responder shows its proposal back as a code with its card; with `link`, the full rendering of the same invitation read after the smaller one, its card is taken first, and its contact opens from the inviter's card in the link it scanned; `not-met` for a link not scanned, `no-card` for a link without a card, `enactment-closed` once the link expired, `not-pending` for a new act once the inviter's acceptance is taken while the enactment is open, `enactment-closed` once it is complete, the code it gave for an act repeated under its `actId` (the journal), `code-too-long` when the code would pass 1200 characters, which a long name in the proposal does: then nothing opens) and `sharedconnect.readBack` (the inviter's camera read that code: the confirmation opens, and with the person's acceptance the contact, from the responder's card in the code), the documents following by a carrier later; the inviter's confirmation as the prompt `shared-connect-confirm`; the messaging identity from `KeyProvider.sharedConnectMessaging(nonce)` (D5); when both cards came, a contact and relationship through the continuity tuple (the responder takes the inviter's card from the link it read where the inviter's issue carries none), otherwise the credentials held in the enactment (a counterpart without a card: Keyring); the view `sharedConnect()` (with `nonce`: the argument of `sharedConnectMessaging` for this side's messaging identity, the responder's own challenge rather than `id`; `accepted`; `backShown`; `relayed`: whether the link of the enactment names a relay, `null` where not known; `petname`: the person's own name for another app's party, set by `sharedconnect.rename` (an enactment without a contact); `failure`: how the counterpart ended an enactment; `decline`: the decline that ended it, `spent` where it answered a proposal on a code already used); retention: a complete enactment and one that opened a contact stay, any other declined or failed one leaves 30 days after it closed; met: this side read or showed the code in one place and the counterpart does not state a link |
| `trust/mapping` | Trust Section 2, 2a, §6.1–§6.5 | the trust act and the class settings (2720–2850), `anchor-mapping@4` issuance (6300/6310, 6420) and verification (6.3, conditions 4a, 4b, 8), the entry commit and the admission bound |
| `trust/star`, `trust/group-star` | Trust §5.1–§5.4, §5.2b | `star@2` and `group-star@1` reconciled per recipient (5.4: salt scope, baseline automaton, completion by the ack), reception with assemblies and lower bounds |
| `trust/entries` | Trust Section 2, §6a.1 | merge (net and manual, 6640), split (2080–2115), departure (2260), the head rule and the binding rule (6605); `trust.rename`, the person's own local name for a contact (`petname`, codec 11; `petnameOf`, `PETNAME_MAX`), kept on a merge from the survivor or else the first named entry, never sent |
| `trust/continuity` | Trust §6a.2, §6a.3 | `continuity-probe@1`: the fresh tuple with its probe, the assembly and the probe a holder keeps; `continuity-mapping/0.1` is a type no holder takes, and the chaining of §6a.4 is not run |
| `trust/recognition`, `trust/recognition-wire`, `trust/recognition-holder`, `trust/recognition-begin`, `trust/unite` | no normative text yet; `spec/status.json` (trust-protocol#271) | the recognition register and its rule over facts; `continuity-mapping/0.2` handed over by a side whose counterpart's probe names a tuple it holds, over the two tuples; two tuples joined into one relationship (`unite`) once the counterpart's mapping over them is verified; the start of the register on a stock of 0.51.0 in `resume` |
| `trust/profile`, `profile` | Trust §6b | `profile@1`: the one revision counter (6450), delivery on the class gates (6455), reception and the image bounds (6475) |
| `trust/duties` | Trust 2850, 6370, 6455, 6595, 6596 | the duties a commit leaves: class on, re-issue after a rotation, the lag rule |
| `access` | Access 0.58 §3, §5.3, §5.4; Replication Contract (Editor's Draft) §4.4, §7 | the group's authority log, stage 1: the envelope `rltp-access/0.25` and its id (3100), the genesis under `linear/0.1` (3.4.1), `member.add` under rules 0–5, `member.leave`, the materialization as a pure function of the accepted set, the admission of entries (form first, held entries for a missing parent, the bounds); the exchange `x-access-entry/0.1`, `x-access-sync/0.1`, `x-access-page/0.1` (unattested exchange profile, no registered adapter); readings against the text in `DEVIATIONS.md` (D1–D4) |
| `membership`, `membership/holder`, `membership/replica` | Membership Tasks 0.21 on Access 0.58 | founding (Access 3.4.1), the prelude (3.5: `membership-prelude-request/0.1`, `membership-prelude-reply/0.1`, the binding per relationship), invite, accept, admission as a `member.add` in the admitting member's log within the bound of 3282, the welcome, the join confirmed by the log (`joining` until then), leave, the log exchanged along the invitation edges, evidence relay and `vouch@2` (Access 5.3), an in-library Access over the groups the holder is a member of |
| `message`, `message/holder` | Message Tasks 0.2 | `message@1`, `k_msg` and its MAC (3); sending on a ready, unblocked relationship with the sender lifetime (5); reception through the stages with the age and future bounds on the time mark, the completion record, the inbox taken over by the app, the rates and the inbox bound as `failed(rate-limited)` (4); the block of a relationship (6010–6030, 6510), its discard of messages and its treatment of invitations and prelude replies (Membership 3115, 3975), the holder's own offers refused (6410) |
| `introduction`, `introduction/holder` | Trust §8 on Delivery §4.4 | the Introduction Act in its three roles: request, forward, reply, the mediator's one ack at its declared delay, the vouchers; the requester's timeout at the act's expiry (8340; A20, spec follow-up 18: no ack timeout of 8690) |
| `receive`, `engine` | Delivery 0.85 §5, §6.1, §6.2 | the sealed envelope and the two key classes, stages 1–9 once per envelope with the dispositions `discarded` and the transient `failed(rate-limited)`, the task register by full task URI, the completed-effect cache with stored acks, the outbox with the status trias, retry by backoff, give-up at the horizon, custody before the trias and the hand-over gate (`pendingTransport`, `mayHandOver`, `close`), ack retries apart from ack retention, the act journal; the gated act (`Engine.gated`, experimental, for the login): a human act whose one POST the engine starts in the branch of its successful commit and nowhere else, after the request's window holds on a clock read at that moment and the engine is found open; the window is judged at both its ends, so a clock set back opens nothing |
| `carrier-identity`, `carrier`, `carrier-holder` | Identity §7a, Delivery §4.4, §5a, Identity §9.3 | the carrier-relationship principal, the carrier port's state machine, proofs, verdicts and recovery |
| `views`, `prompts` | — | the read model: contacts by entry (2120, 2140), groups, prompts, the delivery status |

## Runtime

| Runtime | Status |
|---|---|
| Node 22 | tested in CI (the library job) |
| Node 24 | tested locally |
| Node 20 | the declared minimum (`engines`); Ed25519 and X25519 are in its WebCrypto |
| Chromium 145 | tested by the workbench's end-to-end run (`apps/gesamtsimulator/tests/local-perspective.mjs`) |
| Chromium ≥ 137, Firefox ≥ 129, Safari ≥ 17 | expected: they carry Ed25519 and X25519 in WebCrypto; not tested here |

The WebCrypto handle is resolved when a holder is built, not at import: an
app may pass its own (`createHolder({crypto})`, `seedKeys(seed, crypto)` or `seedKeys(seed, { crypto })`),
and a runtime without Ed25519 or X25519 is reported then as
`CryptoUnavailableError`.

## State, codec and storage

A holder's state is pure JSON under a codec version. The Store port takes
the state as opaque JSON and gives it back; the library decodes it
(`decodeState`), the adapter never migrates.

- **Codec 17** is the format this library writes: codec 16, with every view
  of the star and of the group star kept once. `trustViews` holds each view
  under its digest (`viewDigest`), by kind (`star`, `groupStar`); a tuple's
  sender side (`starOut`, `groupStarOut`) names the view of its baseline
  (`snapshotDigest`) and of every salt in flight (`viewDigest`) and holds no
  content. Every view a sender side names stands in `trustViews`, and every
  view there stands under the digest of its content; a state that breaks
  either is refused. A view no sender side names may stand, and leaves with
  a tick, as its last step. Over a store with a bound on a commit each
  view is a piece of the tick, counted by the rows it is stored in, the
  star's in the order of their digests, then the group star's in the order
  of theirs; the first for which the tick has no room ends the step for
  both kinds, and the next tick, due at once, goes on there. One larger
  than a commit carries is set aside like any piece and passed over (The
  timer). Over a store without a bound all go at once. A `resume` names a time for them as for
  anything a `tick` has to do (The timer). Codec 16 is read through a
  migration that moves each view a sender side held under the digest
  stored beside it; a state whose stored digest is not the digest of that
  view is refused. The star's view is the same toward every contact, so a
  star to N contacts adds one view and N digests to the state. An outbox item of a star or a group star has no
  `envelope` once the document is delivered, late or not; every other item
  has one. An item delivered under codec 16 keeps the envelope it has
  until it leaves the outbox. A state in which another item lacks its
  envelope is refused; an envelope that is there is checked as in
  codec 16. In the
  logical rows test format a view is a row of its own (the cut of version
  3; no device has stored an earlier one).
- **Codec 16**: codec 15, and the
  optional `from` of a continuity duty (`ContinuityDuty.from`): a probe
  duty whose probe goes out once more names the first sequence that
  fulfils it (`trust/recognition-begin.ts`); and the field `recognition`
  required, carrying its phase (`phaseOf`, `trust/recognition-holder.ts`):
  `pending`, the start of the register is pending (a state written by a
  version that kept none, until the resume that starts it); `active`, with
  the register and the own anchors. A holder begins `active`, with the
  empty register. A stored acknowledgement keeps the
  duplicates' answers that are due as a list (`StoredAck.due`, each under
  its number and, where the duplicate's arrival named one, for its own
  line, at most four) and may name the line its document arrived on
  (`StoredAck.via`, written where reception named one). Codec 15 is read through a migration that sets
  the version, writes `pending` for a state without the register and `active`
  for one with it, and turns an acknowledgement's `answerDue` into
  `due: [{ n: answers }]`.
- **Codec 15**: codec 14, and the
  holder's openings (`openings`, `trust/openings.ts`): which tuples led
  its relationships, counted in openings. A tuple opened from codec 15 on
  keeps no list of candidates; they follow from the openings, and the
  recognition register keeps none for it either. Codec 14 is read through
  a migration that gives every tuple held a number and a stretch and
  leaves the lists as they are.
- **Codec 14**: codec 13, and the
  stock holds records of `x-own-log/0.2` beside 0.1 under their ids; what
  it keeps unchecked under `raw:` is, as in codec 13, a piece of another
  version than 0.1, whether or not this library reads it (the next
  `takeOwn` reads it). The event `own.assignment` is of one act of a
  device (`device`, `act`, `digest`); the form of codec 13 stays readable
  in a journal. A pair record of the recognition register carries `sign`,
  the time the document of its last sign of life says it was issued.
  Codec 13 is read through a migration that changes the version and
  gives every pair record `sign`, null.
- **Codec 13** (lib 0.50.0): codec 12, and the
  slice `own`, the stock of the own devices' records (`takeOwn`): the
  records as they came, the original envelopes, the acknowledgement
  facts, and the digests of the outbox items adopted before this codec
  (`legacy`); and the event `own.assignment`. Nothing derived from the
  stock is stored. Codec 12 is read through a migration that adds the
  empty stock and names every adopted outbox item in `legacy`; the item
  stays as it is, and no record is ever matched to it. A stock that does
  not read is not loaded: a record under its id is one of x-own-log/0.1
  in its canonical form, a piece under `raw:` canonical and of another
  version, an acknowledgement fact is kept under what
  it was judged on, and `legacy` is sorted and names every adopted item.
- **Codec 12** (the same release): codec 11, and the
  state may carry `recognition`, the pair register (`trust/pair-register.ts`)
  with the own pair anchor of each tuple it holds. It is the state of
  recognition as a rule over facts (trust-protocol#271); `recognitionOf` and
  `withRecognition` (`./internal`) read and set it. A holder whose state
  carries it enters the tuples it opens into the register, takes
  no `continuity-mapping/0.1`, takes and hands over `continuity-mapping/0.2` and unites
  the relationships its register groups, and lets a relationship depart with its tuples
  (`trust/recognition-holder.ts`, `trust/recognition-wire.ts`). Codec 11 is read through a migration
  that changes the version alone.
- **Codec 11** (lib 0.49.0): codec 10, and a contact
  and a shared-connect enactment may carry `petname`, the person's own local
  name (`rename`, `sharedConnectRename`; checked with `petnameOf`, never
  sent). Codec 10 is read through a migration that changes the version alone.
- **Codec 10** (lib 0.44.0 to 0.48.0): codec 9, and an
  outbox item may carry `adopted: true` (another device of the same
  person sealed and handed out the document; this holder judges the
  counterpart's acknowledgement of it and never hands it out). This
  library makes no such item; one a state of codec 10, 11 or 12 holds is
  read, named in `legacy`, and ends as any item does. An adopted
  item has one attempt and no retry time; its history is `submitted`,
  then `delivered`, or the holder's own give-up and after that `delivered`
  late: no transport reports of it. No act names it among the documents it
  issued. Codec 9 is read through a
  migration that changes the version alone.
- **Codec 9** (lib 0.43.0): codec 8, and every
  tuple carries `candidates` (the own pair labels of its prior candidates
  as they stood when it was opened, a sorted set that never names the
  tuple itself, written once) and `probeIn.kept` (the counterpart's
  highest completed probe as it arrived: its sequence, the blinded values
  of all its chunks as a sorted set, and when its last chunk was taken;
  `null` before a probe completed; it leaves with the first `tick` more than 90
  days after it completed). Nothing reads either yet, and nothing
  on the wire changes. A kept probe adds about 12 KB to the stored state
  per chunk (256 blinded values). Codec 8 is read through a migration
  that gives each tuple the labels of its prior-candidate set, and of each
  held tuple whose counterpart anchor an entry of that set says it
  replaced, as `candidates` (without the tuple's own label), and
  `kept: null`.
- **Codec 8** (lib 0.42.0): codec 7, and an
  encounter record may carry `outAcked: true` (the counterpart
  acknowledged the document that carried the own credential: a verified
  delivery-ack, never an adapter's report). Codec 7 is read through a
  migration that changes the version alone.
- **Codec 7** (lib 0.28.0 to 0.41.0): codec 6 and the
  services the person logged into (`logins.services`, keyed by the SCID
  of the service's DID log: the head of that log as the number of entries
  and the `versionId` of the last, whether it is deactivated, and the
  person's identifier toward the service, its DID log and key counter).
  Experimental: no holder act fills it yet. Codec 6 is read through a
  migration that adds the empty slice.
- **Codec 6** (lib 0.16.0 to 0.27.0): codec 5 and the
  shared-connect enactments (`sharedConnect.enactments`: the flow
  snapshot per enactment, both credentials where it completed, the
  contact it opened). Codec 5 is read through a migration that adds the
  empty slice.
- **Codec 5** (lib 0.13.0 to 0.14.0): a group carries `phase`, `log`,
  `syncs`, `issuer`, `contentKey`, `joinUntil`; codec 4 is read through a
  migration under which a group of the earlier form stands as a member's
  group without a log.
- **Codec 4** (lib 0.10.0 to 0.12.0) holds the state of
  Message Tasks 0.2 (`messages`: the block, the rates, the ready tuples,
  the completion record, the inbox), an outbox item's sender lifetime
  (`expiresAt`) and `failed(task-expired)`, the record of surfaced and the
  register of declined invitations, per stored ack (Delivery 0.85) why it
  counts as sent (`sentBy`: `accepted`, `failed`, `horizon`, present
  exactly when `sent`), whether the adapter holds it (`held`), and the
  duplicates' answers (`answers`, `answerDue`), and an `accepted` outbox
  step that carries `held: true` (Delivery RLTP-DEL-6140), with its
  `delivery.status` event. Its fixtures (`test/fixtures/state-v4*.json`,
  deterministic runs of `test/fixtures/gen-state-v4.mjs`, reproduced in
  `npm test`) cover a settled holder, one with work open (prompts, a
  joining invite, duties, a rotation at step 2, a block and a declined
  invitation), one with a tombstone, a revoked device and carrier entries,
  and one with transport in custody (acks held, accepted, failed and
  unsent, an answer due and one handed over, an own document held, and one
  accepted and held at the recipient); each decodes and re-encodes byte
  for byte.
- **Codec 3** (lib 0.6.0 to 0.9.1) is read through a pure migration that
  sets the version to 4; its fixtures (`test/fixtures/state-v3*.json`)
  stay as written and are tested to migrate and load. Codecs 1 and 2
  (lib 0.4.0, 0.5.0) never held a rolled-out app's state: a state of
  either is `codec-unknown`.
- A newer codec is refused as `codec-newer`, a codec without a validator
  as `codec-unknown`; nothing is read best-effort.
- A codec-3 state written by lib 0.8 names its Trust Task types without
  the `/spec/` segment of Delivery RLTP-DEL-3010 and is refused as
  `codec-type-uri`: a clean cut, no migration. Only the places that hold
  a document's type are read (the outbox items, a received or issued
  invitation, the invite and accept of buffered evidence); text a person
  wrote never refuses a state. The app discards such a state and starts
  afresh.
- `schemas/holder-state-v13.schema.json` (and `-v3` to `-v12` for the
  codecs it reads) describes the codec as a non-normative JSON Schema
  (published with the package). The types `HolderStateV13` to
  `HolderStateV3` (`./internal`) are generated from them
  (`scripts/build-holder-state-types.mjs`); the build holds `HolderStateV13`
  against the library's `HolderState`, and the tests hold each schema
  against the codec's validator on the fixtures and on mutations of them.
  Rules only the codec states: a record's id equals its key, an
  envelope's `rkid` equals its recipient's `keyAgreement`, a set of
  strings is sorted, a tuple is no candidate of itself, an adopted outbox
  item has one of its four histories and is named by no act, an outbox item
  without its envelope is delivered by its last step to a status, what the own
  devices' stock holds reads, an acknowledgement fact lies under what it
  was judged on, and `legacy` is sorted, names each digest
  once and names every adopted item (as above), and a service of
  `logins` keeps the rules of `login/state` (`serviceViolations`: the DID
  names the SCID it stands
  under, the head is the `versionId` of entry `versions`, the identifier's
  log has numbered entries with the members of a log entry, the key counter
  is no greater than the entries after the first); a contact's `petname` is
  as `petnameOf` keeps it; and of the recognition register, what refers from
  one of its fields to another (the lists name held tuples and pairs in
  canonical order, `candidates` and `anchors` have the keys of the tuples,
  the records are those of the pairs taken on, a start carried over holds
  what `carriedOver` gives, and the record's bookkeeping).

**Writing a Store adapter.** Implement `read(): Promise<{state, version}>`
(a deep, independent copy; `null` state and version for an empty store) and
`commit(version, next): Promise<{ok: true, version} | {ok: false, reason:
'conflict'}>` as compare-and-swap: atomic, storing a copy, a version token
never reused in the store's lifetime. The engine relies on that token: a read
that finds the token it decoded last takes that decoded state again, so a store
that reused a token would hand out a state it no longer holds. One writer per
holder; the adapter guarantees it. Then run the contract against it:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { storeContract } from '@real-life/trust-protocol'

storeContract(() => new MyStore(), { test, assert })   // a fresh, empty store per call
```

It checks snapshot isolation, CAS, atomicity, a lost result, the codec
boundary and reopening. Durability across process loss is the persistent
adapter's own test.

**Writing a RecordStore adapter (experimental).** `RecordStore` keeps the
holder's data as rows of text under keys (ASCII letters, digits and
`/ _ . -`, 1 to 240 characters, ordered by code unit) behind one head that
carries the compare-and-swap: `readHead()`, `get(keys, version?)`,
`scan({ from, to?, after?, limit }, version?)` and `commit(expected, change)`,
where `change` is a `write` (on `records`), a `create` (on `empty`), a
`stage` (on `legacy` or `moving`), a `discard` or an `activate` (on
`moving`). `legacy` and `moving` are the one value of the old `Store` still in
force, with a move prepared beside it; `activate` writes the head and replaces
the old value by the `lock` an older library refuses. The adapter is handed
no clock, no codec and no meaning of a key: a fresh token for every
successful commit and never one twice, the token checked before `exists`,
all or nothing, three ends on a sound stock (`ok`, `RecordStoreError('failed')`
with nothing written, `RecordStoreError('unknown')`), copies before the first
wait, one complete stock per read, a lock and a head that stand together. A
stock the store cannot stand behind (a head without the lock, the lock without
a head, rows without either and without a move, a row or head that does not
open) is damaged: `readHead`, every read and every commit reject
`RecordStoreError('damaged')` and nothing is written; it is never read as
`empty` or `legacy`. An adapter tells the lock it wrote from a legacy value
without interpreting the text, by a mark older readers ignore. The header
of `record-store.ts` states every promise, `RECORD_LIMITS` what an adapter
must carry: an act is one commit, so a commit of up to `commitBytes` in up to
`commitRows` rows goes through in one transaction of the database. A larger
one is refused.
`recordCommitRequest`, `recordGetRequest` and `recordScanRequest`
read a request once and refuse a malformed one with a TypeError.

`InMemoryRecordStore` of `./testing` is the reference: connections on one
stock (`connect()`, `close()`), the old port on the same stock (`oldPort()`),
and for tests the ends of the next commit (`fail`), a failing read
(`failRead`), barriers (`hold`) and damage after which every call rejects
`damaged` (`damage`). The suite runs two
connections on a fresh stock per case and reads the whole stock after every
outcome; a case whose hook the driver does not offer is reported as skipped:

```ts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InMemoryRecordStore, recordStoreContract } from '@real-life/trust-protocol/testing'

recordStoreContract(() => new InMemoryRecordStore(), { test, assert })   // a fresh, empty stock per call
```

What the suite cannot force from outside (an error after an accepted write
in the database, an abort after the last request's success, a real quota
end, a lost connection, a restart, sealed rows moved between keys, real
exclusivity of the host) an adapter tests against its database.

### A holder over rows (experimental)

`createHolder` keeps the state as one value and writes it whole at every
commit. The entry point `./rows` opens the same holder over a `RecordStore`,
where a commit writes the rows an act changed. It holds none of the helpers of
`./testing`.

**The format has a test name** (`test-logical-4`). A stock written with it is
not read by a library with a later cut of the rows or with another name of the
format: that library refuses it (`store-unsupported`) and writes nothing. There
is no migration between test formats and none back into the one value. Put no
stock into rows that you cannot do without.

The order is: state of the stock, move, open. Keep every other writer of the
stock out meanwhile.

```ts
import type { KeyProvider, RecordStore } from '@real-life/trust-protocol'
import { clearMoveToRecords, createHolderOnRecords, moveToRecords } from '@real-life/trust-protocol/rows'

/**
 * The holder over rows, or null: the one value stays in force and is opened with `createHolder` as before.
 * `earlierEnded` is the host's knowledge, not the library's: true where this process holds the exclusive lock of the
 * stock, which every opening and every move of it holds until it has ended.
 */
export async function openOverRows (records: RecordStore, rowKey: CryptoKey, keys: KeyProvider, earlierEnded: boolean) {
  const head = await records.readHead()
  if (head.kind === 'moving') {
    // rows of an earlier move beside the one value: cleared only where its mover has ended
    if (!earlierEnded) return null
    const cleared = await clearMoveToRecords(records, { expectedMovingVersion: head.version, predecessorEnded: true })
    if (cleared.kind !== 'cleared') return null
  }
  if (head.kind === 'moving' || head.kind === 'legacy') {
    const { stock } = await moveToRecords(records, { rowKey, onProgress: (p) => console.log(p.phase) })
    if (stock.inForce === 'old-value') return null
    if (stock.next !== 'open-rows') throw new Error(stock.why ?? 'the stock could not be read: ask again later')
  }
  // never told so, the stock stops taking writes once its head lists 64 entries (see `predecessorEnded` below)
  return createHolderOnRecords(records, { rowKey, predecessorEnded: earlierEnded }, { keys })
}
```

- **The state** is what the port says: `records.readHead()` answers `empty`
  (an opening creates the stock), `records` (open), `legacy` (the one value) or
  `moving` (the one value in force, rows of a move beside it). Over `legacy`
  and `moving` an opening rejects with `store-read`; it never moves by itself.
- **The row key** is the host's: a non-extractable WebCrypto key for HMAC with
  SHA-256 of at least 256 bits. The keys of the rows are derived from it. One
  key serves a stock for its whole life; without it the stock cannot be opened.
  Under another key an opening rejects with `store-row-key`, and a move is
  refused with the reason `row-key`; nothing is written. The library has no
  default and does not derive it.
- **`moveToRecords`** leaves the one value in force until the one commit that
  activates the rows. Before that commit it reads the rows back, joins them and
  compares the result with the old value. Everything the stock can cause is a
  result: `kind` says what the call did (`moved`, `already`, `refused`, `busy`,
  `fault`), `stock` what stands now. Go by `stock`:
  - `inForce`: `old-value` (it can be opened as before, whatever else the
    result says), `rows`, `none` or `unknown`.
  - `next`: `open-rows`, open the holder over rows; `later`, another call at a
    later start may succeed; `stop`, another call or an opening of the rows
    would be refused on this stock, for the reason in `why`.
  - `leftover`: rows of a move may stand beside the old value. Clear them,
    once their mover has ended, before the next move.
- **Do not poll with it.** A result `refused` with the reason `moving` has
  decoded the whole old value to say `next`: about a second for 40 MB, and the
  memory for it. Call again at a later start of the app.
- **`clearMoveToRecords`** clears the move observed at one version, and
  nothing else: any write in between makes it `refused` or `stopped`, and the
  host observes again. That the mover has ended is the host's statement
  (`predecessorEnded: true`); the version cannot establish it.
- **`predecessorEnded: true`** of an opening says that every earlier opening of
  this stock, and a move of it, has ended. **Pass it whenever you know that:
  without it a stock stops taking writes.**
  - Why: every opening that writes leaves one entry in the head of the stock,
    however often it writes; so does the opening that creates the stock, and
    the commit that activates a move. By its entry an opening finds out whether
    a commit whose answer was lost has landed. `close()` does not take the
    entry out, and an opening without the statement carries the entries of the
    others on.
  - The limit: the head lists at most 64 entries. At 64, every write of an
    opening that has no entry yet rejects with `InfraError('store-capacity')`
    ("the head would list 65 attempts"). Nothing is written, reading goes on,
    and neither a restart nor another try helps. An opening that has its entry
    writes on.
  - The way out is an opening with `predecessorEnded: true`, also at the limit:
    its first write takes out all entries it found when it opened. Opening and
    reading alone take out nothing.
  - You know it if you hold an exclusive lock for the stock that every opening
    takes before it opens and keeps until its `close()` has resolved or its
    process is gone; or if your process is the only one that ever opens the
    stock, and its earlier opening was closed (`close()` has resolved) or ended
    with the process before. One opening per store is what the holder asks of an
    app anyway.
  - If you cannot know it, leave it out, and expect that the stock takes writes
    until 64 entries are listed (64 openings that wrote, a move counted as
    one) and then only reads, until an opening can say it.
  - Said while an earlier opening still runs, it does no damage to the stock,
    but takes that opening's entry away. If the answer to a commit of that
    opening was lost, it then takes the commit for not written although it
    stands: its subscribers are not told of it. `replay` still finds an act
    that was committed.

An older library refuses a stock in rows as newer than itself. What an opening
does not notice: an earlier state of the whole stock put back, a row's text
changed under its unchanged id, a stock emptied. Who can write to the store is
for the adapter to say.

## Invariants and the generator

`invariants.ts` states predicates over a commit (`state → state'`): the
register and revocation marks only grow, tombstones never shrink, a salt is
issued at most once per tuple, the effect cache holds only completed
digests, `accepted` arises only from a report, a duty leaves only by its
specified fulfilment. `createHolder(ports, {invariants: true})` checks them
on every commit. `test/invariants-generator.test.mjs` runs random sequences
of acts, receives, reports and ticks over two and three holders and checks
every predicate after every step.

## A report for the field

`fieldReport(state)` describes a holder's state (`(await
holder.snapshot()).state`) without its contents, for a person to copy out
of the app when something is wrong: the library's version, the state
format, the phase of recognition, counts (contacts, relationships, tuples,
outbox, acknowledgements unsent, answers due, duties by kind, the
register's pairs by state) and the rules the state breaks, each by name
and count. Its strings are fixed words and its other values counts: no
key, identifier, digest, name, text or time of the state is in it.

```ts
import { decodeState, fieldReport } from '@real-life/trust-protocol'

const now = fieldReport((await holder.snapshot()).state)
const stored = fieldReport(decodeState(raw))
```

## Versions

This package uses its own semver; the specification uses castings.

| Area | Casting | Not in this package |
|---|---|---|
| identity | Identity 0.55 | recovery derivation (§5.3), service identities (§7) |
| encounter | Encounter 0.32, cards 0.25, credentials 0.26 | — |
| shared-connect | ceremony definition `interop/ceremonies/shared-connect.ceremony.json` (tf#1034 draft, 8 Nov 2026) | a messaging channel toward a counterpart without a card (tf discussion #1013); the Encounter casting that adopts the ceremony (D5) |
| trust | Trust Layer 0.31 | the chaining of §6a.4 (`continuity-mapping/0.1`, one side choosing): two encounters of the same two people become one relationship by `continuity-mapping/0.2` (`src/trust/recognition.ts`) |
| membership | Membership Tasks 0.21, Access 0.58 | `access-operation/0.1` (Membership 3.3: this library sends its own `x-membership-welcome/0.1` and the new member fetches the log); an admission prompt after the bound of RLTP-MT-3282; of Access: key distribution and transitions (§7, §9.4 beyond the genesis commitment), the rows of the conflict matrix (3.6) for removal, policy change and transitions, `policy.change`, device cards (5.1), views (7.3), `member.remove`, the pending exit (5.4); the service identity is provisional (D3); one device per person; the log reaches the members along the invitation tree only |
| introduction | Trust 0.31 §8 | how a requester learns the mediator's designator (8.3): this library's mediator sends `x-introduction-offer/0.1` |
| delivery | Delivery 0.85 | transport adapters beyond `./adapters/vti-mediator`; the treatment of incoming documents of the Trust Layer's types under a block (Message Tasks 6240: it waits for the next casting of the Trust Layer; an outgoing introduction toward or through a blocked relationship is refused, 6410) |
| transport adapter | VTI Mediator Adapter Profile 0.30 (§1c, the displayed card's instance, is the host's and the wire's, not the library's) | a change of the carrier nonce N (RLTP-VTI-1245; profile Open Issue 10); the TSP framing, which is the wire binding's (profile §7; `binding/` in the repository); a return from `direct` to `routed` (profile Open Issue 4); sending framework refusals (profile Open Issue 17) |
| message | Message Tasks 0.2 | holding a message unsent until its tuple is ready (5020): `sendMessage` answers `not-ready`, and keeping the message until it can be sent is the app's task; checking `replyTo` against the relationship's history (5120), which is the app's; multi-device (§9); `failed(task-expired)` for a message: every retry horizon the engine admits (at most P90D) ends before the sender lifetime, so where the engine itself gives up an open message at the horizon, the reason is `expired-by-adapter-policy`; one the counterpart holds (`held: true`) is given up at neither |
| did-log, did-resolve (experimental) | did:webvh 1.0; did:vh editor's draft (DIF); did:key; did:peer 0, 2 and 4 | witnesses, watchers, the move of a portable DID, fetching a log, IDNA host names; resolving did:vh and did:scid |
| devices | Identity §5.5 | multi-device production: one writer per holder |

## The contract: the vectors

A version that does not reproduce `vectors/` byte for byte is not a valid
version. The conformance runner checks every cryptographic claim, and every
negative case fails at its declared stage. An implementation in another
language checks itself against the same vectors; it does not need this
package.

## License

[Apache License 2.0](LICENSE). The specification this library implements is
licensed under CC BY 4.0.
