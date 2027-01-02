# Changelog

## Unreleased

- **The entry point `./did-resolve`** (experimental): `resolveDid(did, { now, log, longForms, subtle })` gives the
  Ed25519 keys a DID names for `authentication` and `assertionMethod`, for did:key, did:peer 0, 2 and 4, and
  did:webvh 1.0; `keyNamed(resolved, verificationMethod, relationship)` picks the one a proof names. It sends no
  request: for a did:webvh without its log the result is `needs-log` with the address. `sharedConnect` has the two
  readers under it, `readPeer2` and `readPeer4`.
- **did-log: `portable: true`** in the first entry of a did:webvh log is no longer `unsupported`. The log verifies as
  long as the DID stays where it is; an entry that moves it is `unsupported`. OpenVTC writes its DIDs this way.
  `verifyService` of `./login` refuses a portable service DID as before.
- A did:peer:4 whose document names another controller for a key keeps that controller in the document `parsePeer`
  returns; it was overwritten with the DID. A document that defines one method id twice, differently, is refused;
  the last definition was taken. Which keys the ceremony uses of any other document is unchanged.

- The answer of a `receive` that takes a document for the first time (disposition `unique`) names when the
  acknowledgement it hands out is due again, its first retry or its horizon, whichever comes first, in `nextDueAt`.
  The answer to a document already known hands the acknowledgement out again and names no time: an app that lost the
  first answer gets the time from `resume`. The first answer named neither time, so an app whose timer stands at the
  times it was given offered an acknowledgement its transport had said nothing about only after another call had named
  a time. When the acknowledgement is due is unchanged. Two more answers name what they left out: a `resume` the send
  deadline of a document its duties or sweeps issue, where that comes before the first retry, and a `receive` with the
  disposition `discarded` the time the discard set (`nextDueAt`, optional, on that member of `ReceiveResult`).
- **A reading of the kept probes names the tuples it is owed for.** The duty of the recognition register carries,
  beside `read`, the tuples opened since the names in the register were read (`for`). A kept probe the register has
  names for is read against these tuples alone, and its other names stand; a probe it has no names for, and a duty
  without `for`, is read against every tuple as before. What a process remembers of earlier readings is gone after a
  restart, so the first encounter after a start read every probe against every tuple again (90,000 MACs with 300
  contacts, about 1.5 s in an app on a laptop); it now reads each probe against the one tuple opened. The duty keeps
  kind and version: a library before this one that finds `for` reads everything and ends the duty, with the same
  names. A kept probe whose key the key provider does not give out leaves the reading owed for what it was owed,
  waiting a day (`dueAt`); before, its reading ended and was made up by the next reading of everything. The register, the codec and the
  rows are unchanged.
- **The kept probes are read once.** After every opened tuple the duty read every kept probe against every tuple:
  with 300 contacts and 300 kept probes 90,000 MACs, in one block on the thread. A reading a probe already had is now
  remembered for the process, so a probe read again computes only the tuples that are new (about 600 MACs at the next
  encounter), and the event loop turns between two probes. The memory is bounded (2^14 anchors, 2^12 readings) and
  emptied whole when a bound is passed; nothing of it is stored. The first reading after a start computes everything
  as before. The key of a star and the key of a probe are imported once for the whole list instead of once per
  anchor and per chunk. What is read, sent and stored is unchanged.
- **A star is padded.** Its entries are filled up with random values of the same form to the next positive multiple of
  256 (`STAR_STEP`), sorted together and cut into chunks as before. A star goes to every contact at once, and its
  length told whoever carries it the number of contacts, the same at every account of one person: accounts could be
  put together by it. Every sender with up to 256 contacts now sends stars of one length. What stays visible is the
  step, so whether somebody has more than 256, and the moment of sending. The form on the wire is the same: a
  library without this change takes a padded star, and the view, its digest and the baseline of the sender know no
  padding, so nothing is sent again because of it. The library departs here from RLTP-TRU-5040, by which a star is
  exactly the deliverable set. Price: a star to every contact is 0.54 MB on the way out instead of 0.12 MB with 30
  contacts, 1.8 MB instead of 0.8 MB with 100, 10.2 MB instead of 6.2 MB with 300, and a holder keeps at least 256
  entries, about 12 KB, of the last star of every contact. The figures under 0.53.0 were measured before this change.
- **Breaking** in `visibility`: `buildStarChunks` takes `pad`, the source of 32 random bytes a call, before
  `subtle`, as `buildProbeChunks` does. The star of `vectors/visibility.json` is padded.
- **The logical rows test format** (`./testing`, experimental): the cut has version 4, and a test stock written before
  is not read. Lists that name every relationship were one row each, written whole by every encounter and every card
  shown. A row per element now holds `register.labels`, `entryOrder.heads`, `addresses.tombstones`, `messages.ready`
  and `messages.blocked`; what the recognition register says of the tuples and of pairs of them has a row per tuple and
  per pair, and a pair at rest one that says whether it is dormant, lapsed or awake. The first three lists have an
  order of their own, so a row names the element before it: a stock whose rows are not exactly one such chain is
  refused as damaged. An act inside one relationship writes no row of another; removing a contact writes one more, that
  of the relationship opened after it. Showing a card among 300 contacts writes 3.2 kB instead of 19.6 kB, removing a
  contact 1.4 kB instead of 37.7 kB; the first write of such a stock has 2,747 rows instead of 1,549. The state in
  memory, codec 17 and the store of one value are as they were. Over a persistence that bounds a commit the ready mark
  of each tuple that is gone is a piece of a tick of its own (`work.oversized` names it `ready:<label>`).
- **The entry point `./rows`** (experimental): a host opens a holder over the rows of its own `RecordStore` without
  `./testing`. `createHolderOnRecords(records, { rowKey, predecessorEnded }, ports, opts)` is `createHolder` over rows;
  `moveToRecords(records, { rowKey, onProgress, entropy, subtle })` and
  `clearMoveToRecords(records, { expectedMovingVersion, predecessorEnded: true })` are the move below and its clearing,
  without the page sizes tests set. Types `RecordsOptions`, `RecordsMoveOptions`, `RecordsMoveProgress`,
  `RecordsMoveReason`, `RecordsMoveResult`, `RecordsMoveStock`, `RecordsClearOptions`, `RecordsClearResult`. The format
  keeps its test name (`test-logical-4`): a stock written with it is not read by a later cut or under another name, and
  there is no migration between test formats. `./testing` offers what it offered.
- **The move into the logical rows test format** (`./testing`, experimental): `moveToLogicalRows(records, { rowKey })`
  takes the one value of a `RecordStore` into the format, in place. The rows are staged beside the old value, which
  stays in force and can be read and written through the old port until the one commit that activates them; a write of
  it in between ends the move's right to activate, and the move begins again with the new value. Before the activation
  every row is read back and compared with what was staged, and the rows read are joined the way an opening joins them
  and compared, as canonical text, with the decoded old value: a difference of either kind takes the rows out again and
  is a `fault` (`readback`, `join`). A result says itself what the call did (`kind`, `check`, `reason`, `why`), and in
  `stock` what stands now, from a reading of the head that is the last thing the call asks the store: what is in force
  (`inForce`: `old-value`, `rows`, `none`, `unknown`), whether another call or an opening can help (`next`: `open-rows`,
  `later`, `stop`, the last with a `why` of its own) and whether rows of a move may stand beside the old value
  (`leftover`). The work over the stock is done in pieces between which the event loop turns, each entry of a list and
  of the facts of recognition counted as work like the entry of a map, and of the old value's canonical text only the
  length and a SHA-256 are kept. `onProgress` reports the phase and the stages the store has accepted, of how many. A
  stock that is found damaged after the activation is a `fault` where that is proven under the activation's own token;
  found at a later one the result is `moved`. `stock` speaks of the head last read alone: a finding counts only at the
  token it was made under, so a stock that a later commit has made whole is `open-rows` beside the `fault`. A move whose
  mover has ended is not continued: `clearMoveOn(records, { expectedMovingVersion, predecessorEnded: true })` clears it
  at the version observed. Types `LogicalMoveOptions`, `LogicalMoveProgress`, `LogicalMoveReason`, `LogicalMoveResult`,
  `LogicalMoveStock`. A stock moved is refused by an older library as newer.
- `reportBatch(reports, when)` on the holder: several delivery reports applied in order and committed together, for an
  app whose transport reports many at once. The state, each report's answer and the events are those of the same
  reports made one by one with `report` at that time; the batch has one `commitSeq`, under which its events are
  numbered on, and one announcement to subscribers. The result (`ReportBatchResult`) has one entry per report taken
  and `taken`, their number: at most `REPORT_BATCH_MAX` (256), and fewer where one commit of the store does not carry
  them all, then the rest is handed in again. A later report can make the commit smaller, so three of four may fit
  where one, two and all do not. All, a half, a quarter and so on are tried first, then the other numbers up to
  `REPORT_SEARCH_MAX` (32); a commit is formed for each, the reports are not applied again for each. Where every
  number was refused, as it is of at most 33 reports, the batch rejects with `store-capacity`: one commit carries no
  number of them from the front. Where a number was not tried it rejects with the new `InfraErrorCode`
  `batch-search-limit`. The price of the limit: a batch of more than 33 may get this answer though a number between
  would have fitted. The app then hands the reports in again at most 32 at a time; in batches of that size it never
  meets the code. A value among the first 256 that is no report rejects the whole batch with nothing committed.
  Of several waiting reasons (`awaiting-transport`) that follow each other about one document in a batch the last
  counts; the rest is as if the others had not been reported, so a module derives no event from them. A batch handed in again
  after a commit of unknown outcome therefore announces nothing a second time, derived events included.
  Whether a `tick` has something to do is asked once a batch: work that one report makes and a later one undoes is
  named by no `nextDueAt`. `report` commits as before, one report at a time. Measured in Node over a store in memory, 100
  `accepted` reports at 300 contacts: 0.4 to 0.5 s instead of about 10 s over one value; 0.3 to 0.4 s instead of 0.7 s
  over the logical rows test format, where what a persistent store adds to each of 100 commits is not in the figure.
  The reports of a batch are applied without a pause, so an app that has to stay responsive hands in 10 to 25 at a
  time: in batches of 25 the same take 0.7 to 0.8 s and 0.3 to 0.4 s, the longest block 0.2 to 0.45 s and about 0.1 s,
  where that of one batch is as long as the whole.
- **Stricter:** `report` rejects a value that is not of the form of a `DeliveryReport` with a TypeError, before anything
  is applied and whatever document it names; `reportBatch` rejects the whole batch for one. Until now the form was
  judged only as far as the document asked for it: a status that does not exist, about a document the holder does not
  know, was answered `unknown-digest`; a reason or a refusal's code outside their sets was taken without a word about a
  document that had ended, and ended the retries of an acknowledgement; `held: 'yes'` was read as if it were missing.
  Reports built as the types say are not affected. `late` may be missing, as before, and members the form does not know
  are ignored.
- The chunk rows test format (`./testing`, experimental) refuses a commit larger than a record store carries as a
  matter of size, as the logical rows do, so a batch over it is taken in part instead of rejected.
- Where an unsent document waits (`awaiting-transport`) is one step of its history, the adapter's last word: another
  reason takes the place of the one before, for `report` and `reportBatch`. Until now each change of the reason added
  a step, so an adapter that went to and fro between `offline` and `transport-unreachable`, or two such reports handed
  in again and again, let the history grow without a bound until the document was taken. What the views and
  `pendingTransport` say is as it was; a history that grew before is cut to its last reason by the next other one
  while the document is still submitted; the same reason again and an outcome leave its steps as they are.

## 0.53.0

- A tick that lets many kept probes go is faster: whether an event of the recognition register changed it is read from
  what the event did, not from the text of the whole register, once per probe; and a tick that is cut no longer forms
  the text of a large row again for every piece that rewrites it. Measured in Node over a store in memory, 300 contacts
  with a kept probe each, the first tick after 91 days, where every tuple keeps its candidate list (44,850 names): over
  one value 20.0 s are 0.33 s, over the logical rows test format 33.9 s are 0.48 s. Without lists 1.1 s are 0.29 s and
  1.2 s are 0.35 s. What the register answers to an event, and the state over a store of one value, are byte for byte
  what they were.
- Over a persistence that bounds a commit, a resume or a tick counts a row only where its content is another one than
  when the round began, which is what the rows formats write. Until now it counted every row that was another object,
  also one with the same content: the record of every pair of the recognition register, its facts where only a pair
  changed, whatever a module's hook copied. So a round does more, the same work takes fewer rounds, what is handed out
  can come in another order, and a piece is no longer set aside for a day as too large because of rows that did not
  change. With the library's test stocks: 1,200 pairs and five mappings given up over the logical rows test format took
  7 resumes and take 2, with the same state at the end; 60 pairs and six given up under a bound of 50 rows gave up none
  of them and set all six aside, and now give up all six. A store of one value has no bound and is not concerned.
- **Codec 17**: a view of the star or of the group star is kept once in the state. `trustViews` holds each view under
  its digest, by kind; a tuple's sender side names its baseline and every salt in flight by that digest
  (`snapshotDigest`, `viewDigest`) and holds no content: `snapshot` and the `view` of a salt in flight are no members
  any more. Until now every tuple kept a copy of the view for its baseline and for each salt in flight, and the star's
  view is the same toward every contact: a star to 300 contacts wrote the view 300 times, and again with every further
  star nobody had answered. Measured with the library's test stocks: an admission among 300 contacts changed rows of
  21.6 MB, the fourth in a row that nobody answered 44.7 MB; they are 6.6 MB and 6.8 MB now, of which the documents to
  send are 6.0 MB. With 50 contacts that never answer and the app opened daily for 98 days the state kept 1,400 copies
  of views; it keeps two views. Documents, salts and their order are as they were. A state of codec 16 is read through
  a migration (`MIGRATIONS[16]`); one whose stored digest is not the digest of the view beside it is refused. A state
  in which a sender side names a view that does not stand, or a view stands under another digest than its own, is
  refused on reading and on writing. A view no sender side names any more leaves with a tick, as the tick's last step
  (`HolderModule.discard`): over a store with a bound on a commit each is a piece of the tick, counted by the rows it
  is stored in, first the star's views in the order of their digests, then the group star's in the order of theirs;
  the first for which the tick has no room ends the step for both kinds, and the next tick, due at once, goes on
  there; one larger than a commit carries is set aside like any piece of a tick (below) and passed over. Over a store without a bound all go at once. A `resume`, and an act or a `receive` that drops the last name
  of one, name a time for it as for anything over (below). A rename of an entry rewrites the views a sender side names
  and leaves the others as they stand. As with every codec, a library before this one refuses a state of codec 17 as
  newer. `HolderStateV17` and `schemas/holder-state-v17.schema.json` describe the form. In the logical rows test
  format (`./testing`, experimental) a view is a row of its own, and the cut has version 3: a test stock written
  before is not read. Over a persistence that bounds a commit, a piece of a resume that was set aside as too large is
  tried again at once when another piece wrote the view it names and it fits a commit without it.
- **Codec 17**, the outbox: an item of the star or of the group star has no `envelope` once the document is delivered,
  by an acknowledgement or by a report, also where it comes after a failure. Everything else of the item stays, and so
  does what a late acknowledgement and the star's completion read. An item that is open or failed has its envelope,
  and so has every other type, a message above all, whatever its status. Nothing hands a delivered document out;
  where the library would have to hand out an envelope that is not there, it throws. Measured with contacts admitted
  one after another, each star to everybody there delivered: with 10 contacts the 55 stars take 0.027 MB of the outbox
  instead of 0.096 MB, with 100 contacts the 5,050 stars take 2.5 MB instead of 27.8 MB, until the retention takes the
  items out. A stock of codec 16 is not trimmed: what was delivered under it keeps its envelope until it leaves. The
  codec refuses an outbox item without its envelope anywhere else, and checks one that is there as codec 16 did. In the
  types, `envelope` of `OutboxItem` and of `OutboxItemV17` is optional.
- **What one counterpart can make a holder store through a star it never completes is bounded at 1 MiB.** Chunks of a
  star without the last one need a relationship and nothing more, and the open assembly is part of that
  relationship's stored state. The receiver's resource limit (Trust 5365) was 1,024 chunks, about 50 MB; it is 21
  chunks of up to 1,024 entries, 21,504 contacts (`ASSEMBLY_LIMIT.star`, derived from `STAR_ASSEMBLY_BYTES` in
  `trust/star.ts`, internal). Nothing else about the limit changes.
  - For a receiver: a chunk above the limit answers `discarded` with `resource-limit`, without an acknowledgement; the
    open assembly is dropped, later chunks under that salt are refused (5366; one acknowledged before is still answered
    `duplicate-known` with its acknowledgement), a higher salt starts anew, and the star accepted before stays.
  - Star data over the bound that an earlier version stored is read as before and let go, by the next chunk that
    changes that counterpart's star or by a `tick`, like anything over: a `resume` names a time for it, and over a
    store that bounds a commit it goes a relationship at a time, over several ticks where one commit does not carry all
    of it. What is left of a relationship that no commit carries stands set aside (`work.oversized`, `work: 'expiry'`),
    as below. An open assembly goes as at the limit. An accepted star of more than 21,504 entries is dropped too, by
    this library's own policy (5365 speaks of the open assembly alone), and one returns only when the sender's view
    changes, for the sender holds the old one as delivered. Its salt stays taken (5150). The contacts it matched leave
    `sharedContacts` of that contact, which is absent where no other star stands; the commit is announced to
    `subscribe` like every other, with no event of its own.
  - For a sender: a star of up to 21,504 contacts is received whole, as before (10,000 contacts are 10 chunks, 472 kB
    stored). A larger one, which was taken up to 1,048,576 contacts, converges with no receiver on this version: its
    delivery is never completed, and the sender issues the star again under a new salt each time one has failed at its
    horizon. The receiver keeps the last star it accepted within the limit; the sender is not told the reason.
- **Breaking for a `RecordStore` adapter (experimental):** the contract of the port asks for larger commits.
  `RECORD_LIMITS`, what every adapter must carry, has `commitBytes` 32 MiB (was 4 MiB) and `commitRows` 4,096 (was
  2,000), each commit in one transaction of the adapter's database: one act is one commit, and ordinary acts of an
  installation with a few hundred contacts are larger than the old limits. The other limits stay; a page of a scan is
  still bounded by 4 MiB. `recordStoreContract` holds an adapter to it with commits of exactly each limit and of both
  (cases 19b to 19d) and to refusing one byte and one row more with a TypeError, nothing written. While such a commit
  runs, and after it, the whole stock is read through the second connection: head, rows and lock are the old ones under
  the old token and the new ones, complete, under the token the commit returns. The same holds for a full `create`,
  `stage`, `discard` and `activate` (19f, 19g, where the driver offers `oldPort`), and a full commit that conflicts,
  meets a row or aborts part-way leaves the old stock (19e, where it offers `fail`). Every page of a scan there is held
  to its limit, to `pageBytes` and to `more`, which says that a further row is in the range, never an empty page; a
  `get` answers all its keys whatever their size. What need not land together keeps pages of 4 MiB: the stages of
  `moveToRows` and a stock written by `writeLogicalStockFrom`.
- `moveToRows` plans its stages in time linear in their number of chunks, with the same stages as before.
- `recordTextBytes` counts well-formed text with `TextEncoder.encodeInto` where the host has it, with the same result for
  every string and nothing allocated per value, and a commit request counts each of its texts once.
- Over a persistence that bounds a commit, one `resume` does a bounded amount of work: about a quarter of what one
  commit carries, in bytes and in rows. Today that is the logical rows test format alone; over a `Store` a resume
  stays one commit, as before. What is owed at once can be more than one commit carries (after one new contact the
  star to every contact: 6.6 MB at 300 contacts, growing with the square of their number). While work is left, `nextDueAt` is the time the resume was
  called with, as it already was for work a resume had to put off: an app that runs `resume` whenever it is due needs
  no change. Every such resume completes, so `pendingTransport` answers after the first one. Each document is issued
  once, and what is owed to one recipient under one duty or star is never cut; after an act between two such resumes
  a contact not served yet gets the new form alone. `duty.unsupported` is announced by the last resume of such a
  series.
- `tick` is bounded in the same way over such a persistence. After a long absence more can be over than one commit
  carries (4,400 rows at 300 contacts after 91 days, 10,400 with 5,000 sent messages that ended), and the tick was
  refused with `store-capacity` each time it was called. It now lets go what a quarter of a commit takes and names the
  time it was called with as `nextDueAt` while something over is left: an app that sets its timer by the `nextDueAt`
  of a `tick` too needs no change. An act of the journal leaves with the documents it alone names, an address key with
  its tombstone, a kept probe with its names in the recognition register. What is let go, and when it is over, does
  not change. A piece larger than one commit carries is set aside, as for `resume`, and `work.oversized` names it with
  the new value `expiry` of `work`. It stays past its time until it goes: a retired address key of a relationship that
  grew too large is accepted until then, and a probe on it kept. Once a row it rewrites has changed it is due like
  anything over, if a commit carries it. A module's `retain` is handed the room of the tick: it asks before each
  piece, and what it lets go without asking is one piece, `retain:<module>`. Over a `Store` a tick stays one commit,
  byte for byte the same.
- For a module (`HolderOptions.modules`): its `retain`, `released`, `keepKeys` and `discard` are run by every act,
  `receive`, `report` and `resume` as well, to say whether a `tick` has something to do; nothing of that is written.
  One operation can run each of them several times: it can ask that question more than once, a `retain` or `discard`
  that does not fit is run again with less room, and a commit that is refused is formed again. No number is promised.
  They have to be what they were to be before: pure, on states that may never be stored; and they
  have to be cheap, not throw, and find nothing more to do on the state they returned. A hook that throws fails the
  `tick`; the operation that asked completes, and names a time for a `tick` once a day.
- `nextDueAt` names expiry work that is over already, over any store. A `resume` names a time a second after its own
  while a `tick` has something to do, so what passed its time while the holder was closed is let go right after the
  first `resume` of the next opening, where the timer is kept as the README says. An act or a `receive` that makes
  something over at once names its own time: a contact removed leaves an address key that is past its retention.
- `resume` names the time it was called with for work that is due at once, also where the clock of the device was set
  back. Before, it named the later time of the last commit, and an app waited for it.
- New event `work.oversized` (`work`, `ref`, `contactId` wherever the work is toward one contact): over such a
  persistence a piece of work that is larger than one commit carries is set aside. It is not done and stays owed; the
  `resume` completes without it, and the transport opens. Before, one such piece, which a counterpart can bring about
  with a star it never ends, made every resume throw, and nothing was sent. Acts and receipts that have to rewrite the
  relationship that grew are still refused with `store-capacity`, also where they concern another contact that its
  star names. The event comes when a piece is set aside, and once more after an opening of the holder. The type
  `HolderEvent` gains a member; no stored state holds it.
- Where the start of the recognition register is larger than one commit carries, the phase stays `pending` and the
  `resume` goes on, as for its other causes; before, the resume threw.
- The logical rows test format (`./testing`, experimental, test stocks only) derives its row keys. A record key is
  `r/<k>/<h>`, both parts HMACs under a row key the host hands in, cut short: `<k>` of the row's collection, `<h>`
  of its path. So a path cannot be read from a stored key. A stored key is a stable pseudonym of one row and shows
  which rows are of one collection; the number of rows and their sizes stay visible. The length of a path is bound
  by the envelope (65,256 bytes) and no longer by the length of a record key. The value of a row is an envelope:
  the canonical JSON of its path and of the attempt id of the commit that wrote it, a line break, the row's text as
  it is. The format is `test-logical-4`; a stock of an earlier layout is refused.
  - **Breaking, `./testing` only:** `createLogicalHolder`, `createLogicalEngine`, `createLogicalHolderOn`,
    `logicalStockFrom`, `writeLogicalStockFrom` and the `state` of a `LogicalStock` require `{ rowKey }`, a
    non-extractable `CryptoKey` for HMAC with SHA-256, of at least 256 bits, that may sign. There is no default.
  - The head of a stock carries a check value of its row key. A stock under another row key is refused with the new
    `InfraErrorCode` `store-row-key` at the opening, at every read and at settling, before a row is read; nothing
    is written, and the engine is not locked. A commit replaces and deletes a row under the key it was read at, and
    a change of a row that does not stand is refused before the store is called. A new row is an `add`: where
    another row stands at its key, the commit is refused as damage and nothing is written.
  - The head lists the row families the stock holds (`a`, the attempts; `r`, the state rows), each with its version;
    the version of `r` is the version of the cut. Every head read is judged by one function in one order. A head this
    library has no rule for (another format name, a family, a version or a member it does not know) is
    refused with the new `InfraErrorCode` `store-unsupported`, at the opening, at every read and at settling, before
    a row is read; nothing is written, and the engine is not locked. A broken head is `store-damaged` at the opening
    too, where it was `store-read`.
  - A load finds a row outside the listed families, by one scan of one row in each gap between them, and an attempt
    row that contradicts the head's list. Both are `store-damaged`.
  - The head carries the root of a tree over the state rows, a hash of the set of their keys and of the ids of the
    commits that wrote them, required of an empty stock too. A load forms it from the rows it read and compares it
    before it takes the state: a row missing, one too many, an older one put back, one moved to another key, or the
    head of an earlier commit beside newer rows is `store-damaged`. Not found: the whole stock as it was at an
    earlier time, its head and its rows together (the rows changed since are enough); a stock emptied; and a text
    changed under its id. A commit forms the next root from the tree in memory, hashing again only what it touches;
    its head grows by 53 bytes. A digest that fails is `key-provider`, as a failing HMAC of the row key is: nothing is
    written, and the next call goes on.

## 0.52.1

- The pair register no longer serialises its facts where an event leaves them alone. Every document taken is a sign
  of life of its counterpart, and each one had the whole register, with the candidates and the openings that grow
  with the contacts, written as text eight times to find that nothing in the facts had changed. `advance` and
  `commit` (`trust/pair-register.ts`, internal) hand on the very facts object an event does not touch and compare
  the facts by value only where the object is another; `withLife` (`trust/recognition-wire.ts`) takes the `effect`
  that `commit` states. Every answer is the value it was: `test/register-compare.test.mjs` holds the digests of
  generated runs taken from the code before.
- Opening a stock of the logical rows test format takes less work per row, with every answer as it was.
  `pathOfKey` (`rows-logical.ts`, internal) decodes a row key by a table into one buffer and decides whether it is
  the canonical base64url by its characters, its length and the unused bits of the last character, where it
  encoded the bytes again. `join` (`rows-cut.ts`, internal) still refuses every row text that is not its canonical
  form; it writes the text again with `JSON.stringify` where that provably gives what `jcs` gives (members in
  order, no escaped surrogate, at most 64 levels) and asks `jcs` for every other text.
  `test/rows-key.test.mjs` holds both to the plain form of the rule. Measured in Node in alternation with the
  code before (twice, on a shared machine), an opening takes 299 and 302 ms at 300 contacts (before: 422 and 421 ms)
  and 94 and 96 ms at 100 (139 and 138 ms).

## 0.52.0

- **Recognition is on** (trust-protocol#271, step 4c). A holder keeps the recognition register from its first
  state: two encounters of the same two people become one contact on both sides by the continuity mapping 0.2,
  in any order, and a message under way meanwhile is taken on any tuple of the relationship. The rule of Trust
  0.31 (the continuity mapping 0.1 with its choice, report and alignment) runs on no holder; a mapping 0.1 that
  arrives is an unknown type, also one the holder took before: it is refused, not answered from its cache.
  - **A stock of 0.51.0** (codec 13) opens with the start pending (`recognition: { phase: 'pending' }`, written
    by the migration). The next `resume` ends what the mapping 0.1 left (its duties leave, its documents under
    way end, before the outbox tries anything again) and makes the start from what the state holds: the register
    over the tuples as the relationships group them, a mapping 0.2 over every chained pair and every hit of a
    kept probe, the probe once more on the heads that need it. No relationship, contact or head moves by the
    start. Where it cannot be made the resume succeeds all the same, everything else runs, and the next resume
    tries again.
  - **Between versions.** A holder with the register and one of 0.51.0 lose nothing they hold and stay two
    contacts to each other where they were two, until both have upgraded. One case costs a message: where the
    side on 0.51.0 leads another tuple than the one a message is written on, it refuses the message
    (`RLTP-TRU-6240`, as 0.51.0 does to 0.51.0); the sender keeps trying for the retry horizon (seven days),
    the message arrives if the receiver upgrades in that time, and is `failed` (`expired-by-adapter-policy`)
    at the sender otherwise.
  - **Breaking:** `./testing` no longer exports `RECOGNITION_BEGIN`, and the testing command
    `recognition.begin` is gone: a fresh holder keeps the register, and a stock of 0.51.0 starts in `resume`.
    `stateBuilder` builds a state `active` with its register where that can be said without keys (every
    relationship one tuple, no candidates, no kept probe) and `pending` otherwise. The error
    `recognition-held` is gone from `ActError` (`trust.depart`, below).
  - The code of the chaining of Trust §6a.4 is removed from `trust/continuity.ts`: the record side's choice, the
    match report, the alignment, the candidate substitution and the chain append. `./internal` no longer exports
    `chainTuple` and `substitutePrior`; two relationships become one by `unite` (`trust/unite.ts`), called by the
    register's projection. `continuity-mapping/0.1` stays a type no holder takes; the wire functions of the root
    module (`continuity.ts`) are unchanged.
- The start of the register reads every kept probe against every tuple the holder holds (`keptNames` in
  `continuity-mapping.ts`). It derived the probe key once per pair of them; the key is that of the arrival tuple
  alone, so it is now derived and imported once per probe; the MACs of a probe are computed one after the other,
  so that a crypto provider that carries few operations at a time is never asked for more than one.
  The names are the same. New beside `macU` in the `visibility` exports: `macKey` (its key, imported once) and
  `macUBy` (the MAC under such a key). Measured in Node with keys from the seed (`test/measure-recognition-start.mjs`, new;
  a stock of contacts met once each), the first `resume` of a stock whose start is pending takes 115 ms at 30
  contacts, 569 ms at 100 and 4.4 s at 300 (before: 233 ms, 1.8 s, 13.3 s); the same resume of a stock that
  keeps the register takes 35, 82 and 323 ms. The number of MACs still grows with the square of the tuples.
- Cutting a row text into fragments or chunks (`cutByBytes` in `rows-format.ts`, internal) no longer counts the
  bytes of a text that cannot reach the limit: a text of at most a third of the limit in UTF-16 units is one
  piece. Every text is cut as before. Joining a stock of rows re-cuts every row text to check its fragments;
  measured in Node (`measure-open-logical.mjs`, twice in alternation), an opening at 300 contacts takes 346 and
  367 ms instead of 382 and 417 ms.
- A commit on the logical rows test format (`createLogicalEngine`, `createLogicalHolder`) validates only what the
  act changed: its admission (`admitFrozenCanonical` in `codec.ts`, internal) skips an object that already passed
  the same validator inside an admission of a deep-frozen tree, which every subtree the diff did not touch did,
  and runs a cross-check (`adoptedNotJournaled`, `ownStockReads`, the refusal of earlier Type URIs) only for slice
  objects it has not passed on. The memo is kept per validator, records only objects frozen at every depth, each after it passed,
  and only the containers of the cut (wrappers, maps, entries). The cold load freezes the joined state before it
  admits it, so the first commit after an opening is as cheap. Every state is accepted or refused as before, with
  the same error and path. `admitCanonical`, `decodeState` and `encodeState` validate everything, as before.
- `fieldReport(state)`: a report on a holder's state with no contents, for a person to copy out of the app when
  something is wrong (trust-protocol#271). Fixed names and numbers only: the library's version (`LIBRARY_VERSION`,
  new), the state format the library writes and the one the state names, the phase of recognition, counts
  (contacts, relationships and those of several tuples, tuples, groups, outbox, effects, acknowledgements unsent,
  answers due, duties by kind, prompts, rotations, and with the register its pairs by state), and the rules the
  state breaks, each by its name and how often, never with its detail. A duty kind or a rule name this version
  does not know is counted under `other`. No key, identifier, digest, name, text or time of the state is in it;
  the function reads the state it is given, writes nothing and calls no port.
- `receive(env, when, { via })`: the app names the line an envelope arrived on (`Via`: the origin of the binding
  and its carrier nonce, as `RelationshipView.bindings` gives them), and the holder keeps it with what it owes
  for the document, in the commit of the reception (trust-protocol#271, step 4c). The acknowledgement names it
  where it is handed out (`Outbound.via`), in its retries and in its transport entry (`TransportEntry.via`), so
  that it goes back where the document came from, also after a restart. The answer to a duplicate names the
  line the duplicate arrived on: an answer is due per line, each under its own number (`StoredAck.due`), beside
  the acknowledgement's own retries on the line of the original; duplicates that name no line share one, as
  before. A holder keeps `ANSWERS_DUE_MAX` (4) answers due for one document; a duplicate on a further line is
  refused for now (`failed`, `rate-limited`: nothing handed out, nothing written), so that whoever fetched it
  brings it again. The value is the app's: the library reads nothing from it and it is never on the wire. An
  app that names no line gets what it got before.
- `DeliveryReport.resend`: a report about the hand-over of a duplicate's answer names the answer's number and
  changes nothing of the acknowledgement's own retries (until now `accepted` for the answer ended the retries,
  also where they were on another line and had not begun). The VTI mediator adapter names it in `report(id)`.
  The answer `receive` hands out for a duplicate carries its number (`Outbound.resend`), also where one is due
  for its line already, so that an app that sends it itself can report it: `accepted`, `delivered` or `failed`
  with the number ends that answer where it is still due; `awaiting-transport` ends nothing.
- `reconcile(view, holder, now, { line })` of the VTI mediator adapter: the line the adapter's wire serves. An
  entry that names a line (`TransportEntry.via`) is filed only by the adapter of that line; for any other adapter,
  and for one given no line, it stays with the holder, neither filed nor handed over. Entries that name no line
  are taken as before.
- Codec 16: `StoredAck.due` replaces `answerDue`. The duplicates' answers that are
  due are a list, each entry under its number (`n`, ascending, at most `answers`) and, where the duplicate's arrival
  named one, for its own line (`via`); never empty, at most four, no two entries for the same line. `StoredAck.via` (new, of the
  form `Via { domain, nonce }`) names the line the document arrived on. `MIGRATIONS[15]` turns
  an ack's `answerDue` (with `answers: k`) into `due: [{ n: k }]`; codecs up to 15 keep `answerDue`.
- An opening on the row test formats (`createRowsEngine`, `createLogicalEngine` and their holders) loads the stock
  once: the state it admitted becomes the engine's cache under the token it was read at, so the first read after
  the opening reads the head only (on a stock of 300 contacts the second load was about 80 % of a cold open). An
  opening whose last step is its own create hands over nothing; a stock that moved meanwhile is loaded by its new
  token as for any read.
- An opening on the store port (`createEngine`, `createHolder`) hands over as well: the stored state is decoded
  once, at the opening, and the first read after it takes that state by its token (the decode of a stock of 300
  contacts ran twice at every start). The opening looks at a snapshot's `state` once (was twice); the first view
  after it looks at none.
- A holder whose start is pending settles and starts before every resume (trust-protocol#271, step 4c). Two steps,
  each in a commit of its own, before the outbox, the duties and the sweeps run and before anything is handed
  over (`recognitionOpening` in `trust/recognition-begin.ts`): `recognition.settle` ends what the earlier rule's
  mapping left on such a state (its duties leave, its documents under way end as `failed(task-expired)`), with
  no key, so that no document of that rule is handed over once it has ended, also on a state that was written
  pending with that work still standing; `recognition.start` makes the whole start or nothing. Where the start
  cannot be made (a port fails, a key does not answer for a kept probe or for a mapping to issue, the stock
  cannot be carried over, a duty of another library stands where the start needs one) the resume succeeds, what
  is due goes out, the phase stays `pending`, and the next resume tries again on the state it finds; where
  waiting may help, the result's `nextDueAt` names a time (`START_RETRY_MS`, `START_UNREAD_MS`). A port
  of the start (the key store, the entropy, the crypto handle) is given `START_WAIT_MS` (ten seconds of wall
  time) for each answer: where one does not come the resume goes on without the start, and a start whose ports
  go on answering runs to its end however many tuples it reads (a bound on the attempt as a whole would leave
  a holder with a slow key store pending for good, every attempt beginning with the first key). A holder is `active` only with the complete register. `prepareStart` and `applyStart` throw
  `StartBlocked` for what leaves a start pending, `issuedFor` throws `KeyMissing` where a key of a pair is not
  there; a port that fails reaches the step as the engine's `InfraError`, and an operation of WebCrypto that
  fails as an `OperationError` leaves the start pending in the same way; anything else is a fault and fails
  the resume. A stock of 0.51.0 is pending when it is opened.
- `HolderModule.withholds`: a document of the outbox a module withholds on a state. The transport view does not
  offer it and no permission to hand it over holds, also one given before, whatever engine reads the state.
  The continuity module withholds every mapping 0.1.
- `HolderModule.opening`: what a module settles before a resume, by name. The engine runs each step, in the
  order registered, as a commit of its own (an act under that name, not human, no input) before every resume;
  its events come first in the resume's result and the earliest time it names is the result's where the resume
  names none earlier. A step that changes nothing commits nothing. A step that throws fails the resume. A step
  writes no act into the journal and hands nothing over: the engine refuses that before anything is written. A
  step under the name of a command or a gated act, whichever is registered first, or a human one, is refused
  at registration.
- The rules of the commit let a duty of the earlier rule's mapping leave, and a document of it under way end,
  in the two opening steps on a state whose start is pending, and by no other act.
- `pendingTransport` finds the effect of each acknowledgement's digest through a lookup built once per call,
  not by a scan of all effects per acknowledgement (acknowledgements times effects): at 3000 unsent
  acknowledgements about 50 ms a call instead of about 1.7 s. The entries, their order and the types are
  unchanged.
- Three reads an app makes after every commit no longer scan the whole stock once per item. The contact view
  reads each relationship's `chainedFrom` through a map of the relationships chained into each, built once per
  view, instead of a scan of all relationships per relationship and again per husk (`husksOf`), and takes the
  open anchor-mapping duties and the ready tuples as sets, once per view, instead of a scan per contact.
  `deliveryStatus` finds the items of a digest or thread through an index of the outbox built once per committed
  state and shared by a `views()` object and the holder's own `deliveryStatus`, instead of a filter over the
  whole outbox per call. A report of an acknowledgement and the step after an answer's hand-over find the effect
  through `ackEffects`, the rule `pendingTransport` and the gate use, built once per committed state, so the gate
  over every entry of one transport view no longer builds it per entry. The inbox view and the message module's
  retention and inbox bound place tuples through one label index per read (`tupleIndex`, which `tupleByLabel`
  reads). The results, their order and the types are unchanged.
- `RelationshipView.bindings` (`CarrierBindingView`): every carrier binding a relationship is reached on
  (trust-protocol#271, step 4c). Beside the relationship's own nonce (`sends: true`, as `carrierNonce` and
  `counterpartDeliveryHints` show it) the view lists the nonce a relationship united or chained into it was
  opened with, under that relationship's id (`domain`), with the own key-agreement ids of the tuples opened
  under it and the hints of the counterpart's card of that enactment, as long as one of those keys is held.
  The domain is read from the enactment that opened the tuple (encounter record or shared-connect enactment),
  never from the label alone. An app that runs one adapter instance per binding keeps fetching what the
  counterpart deposited at a binding the relationship no longer sends on; until now a chained relationship
  showed no nonce and the app closed its instance. A view only: no state changes, `carrierNonce` and
  `counterpartDeliveryHints` are as before.
- A message is taken on any tuple of a live relationship whose key is held, not only on the tuple that leads
  it (trust-protocol#271, step 4c). The two sides of a relationship can lead different tuples for a while (one
  chained or united, the other not yet); what one of them sent to the tuple it led was refused on the other side
  (RLTP-TRU-6240) and failed at the sender's horizon. Everything else of the reception stands: the key of the
  tuple is live, the tuple is the relationship's, the issuer its counterpart, the MAC that of the arrival tuple.
  The message is booked at the tuple it arrived on; the bounds (rate, inbox), the block and the one effect per
  `mid` are the relationship's: the same message on another tuple of the relationship is taken with no second
  effect, another body under its `mid` is refused there too. A type that was refused on a tuple that
  does not lead is refused there as before. A message
  that is not taken on such a tuple (a full inbox, the rate, another body under a known `mid`), whose MAC holds
  and whose `sentAt` is inside the window a message is taken in, is a sign of life for the register, as the
  refused message was before. The event `message.received` names the contact
  the inbox shows the message under.
- `TaskHandler.anyTuple`: a handler under the tuple binding may take its type on any tuple of a live
  relationship (true or absent; not beside `pinned`).
- Two relationships that become one count their message and invite rates together (`unite`): the one that
  stays counts what the one taken in counted.
- Internal, nothing uses it yet: a holder state is cut into logical rows and joined back without loss
  (`rows-cut.ts`, in no entry point; `test/rows-cut.test.mjs`).
- Internal, nothing uses it yet: what a commit changes, in rows of that cut, found by object identity, and the next
  snapshot built from it, sharing every part that did not change (`rows-diff.ts`, in no entry point;
  `test/rows-diff.test.mjs`, `test/measure-rows-diff.mjs`). Each change names the old rows it leaves stale. The cut
  now refuses an entry whose id member is not its key (`id-differs`), with the one check `join` uses.
- Experimental, test stocks only: a second test format of the engine's state in a record store, a row per row of
  the cut, where a commit writes only the rows the act changed (`engine-logical.ts`, `rows-logical.ts`; in
  `./testing`: `logicalStock`, `logicalStockFrom`, `createLogicalEngine`, `createLogicalHolder`, and over a record
  store the caller gives `createLogicalHolderOn`, `writeLogicalStockFrom`). No tree, no derived keys, no envelope,
  no bounded tick, no reader of another codec (refused as `codec-unknown` or `codec-newer`): a missing or stale row
  is not detected. The attempts, their ownership and settling are one implementation for both row formats
  (`rows-attempts.ts`). Tests: `test/engine-logical.test.mjs`, `test/engine-logical-model.test.mjs`,
  `test/engine-logical-deltas.test.mjs`; measurement: `test/measure-rows-logical.mjs`.

- A next state that names a document type in the form before Delivery 0.84 is refused before it is written
  (`codec-type-uri`, from `encodeState` and from the engine's commit path, at the path `decodeState` names). Until
  now such a state was committed and refused on every later read, so the holder could no longer open its own
  store. The act that would produce it is rejected, nothing is stored, and the holder goes on.
- The field `recognition` of the holder's state at codec 16 is required and carries its phase
  (trust-protocol#271, step 4c): `{ phase: 'pending' }`, the start of the register is pending;
  `{ phase: 'active', register, anchors }`, the holder keeps the register. `MIGRATIONS[15]` writes `pending` for a
  codec-15 state without the register and `active`, with the same register and anchors, for one with it; a fresh
  state is `active` with the empty register. `phaseOf` (`trust/recognition-holder.ts`) reads the phase;
  `recognitionOf` reads the register where the phase is `active`. The rules of the commit add that the phase never
  goes back.
- The phase `pending`: the earlier rule has ended and the start is pending. While it lasts the holder loses
  nothing the start reads: no address key of a held tuple and no kept probe is let go by a tick; a probe that
  completes is kept and acknowledged and nothing follows from it; a tuple is opened without prior candidates and
  its probe names the candidates of the openings; no mapping is taken, 0.1 or 0.2, fresh or known (an unknown
  type; an acknowledgement earned before is still handed over), and none is issued. Messages, encounters, a
  relationship that departs and transport are as they were. The start then runs on the state as it stands.
- A holder that keeps the recognition register lets a relationship depart (trust-protocol#271; R15). `trust.depart`
  is no longer refused there, and the error `recognition-held` is gone from `ActError`. In the commit of the
  departure the relationships the act selects leave with their tuples (a contact, an alias, or one relationship
  by `relationshipId`); the register loses those tuples with everything that names one of them and their own
  anchors (`departed`); every mapping 0.2 of a pair with such an end that the outbox still has under way is
  failed by the engine (`Applied.close`, `failed(task-expired)`, a `delivery.status` event). Nothing else of the
  register moves. A document the transport had already taken may still reach the counterpart, which is told
  nothing; its acknowledgement and its own mapping find no pair here and unite nothing. The rules of the commit
  bind this to the act: only `trust.depart` takes a tuple from the register, the register after it is the one
  before without the tuples of the relationships that left, and the act ends only the documents of the pairs
  that went.
- A stock whose holder had let a contact go starts as any other: the register holds, of what a tuple was opened
  with, the candidates that are still held; the list at the tuple is history and stays as written. A probe sent
  once more names only candidates that are held, and a head whose only candidate left sends none.
- The rule of a departure for the recognition register (trust-protocol#271; R15 of the model, port-experimente
  `src/lab/wiedererkennung`): `withoutTuples` and `restWithout` (`trust/recognition.ts`), `departed`
  (`trust/pair-register.ts`) and `withDeparted` (`trust/recognition-wire.ts`). The tuples of whole relationships
  leave the register with everything that names one of them; what stays is exactly what it was, because a
  departure is no event of the register (no clock, no key, no reading). `departed` names the documents the pairs
  that go had handed over.
  The eight traces of the model with a departure are read by the rule and by the register
  (`test/fixtures/recognition`). A union of the facts of two holders carries no departure (`unionFacts`).
- Internal: the engine's persistence seam admits states itself (validates a read or a next state and makes the
  engine's frozen snapshot), and a write's proof is a variant per format; nothing behaves differently
  (`test/engine-admit.test.mjs`).
- Internal: the recognition register is tested against the published library (trust-protocol#271, step 4b-3c
  c-3; `test/recognition-versions.test.mjs`, the dev dependency `rltp-0-51`: 0.51.0 as npm serves it). 0.51.0
  against itself rests after a day as written (`test/recognition-legacy.test.mjs`). A holder
  written by 0.51.0 is opened by this library over its store and begins while the other side stays on 0.51.0,
  for hours and days, with messages exchanged across the two rules; then the other follows, in both orders. A
  holder that keeps the register meets one of 0.51.0, either way round; a message under way and an open request
  cross the upgrade. The scenarios take a library per person (`test/fixtures/gen-recognition-legacy.mjs`).
- The start of the register on a state that has none (trust-protocol#271, step 4b-3c c-2b;
  `trust/recognition-begin.ts`) carries the state over in one commit. The
  register starts with the tuples as the relationships hold them, the own pair anchor of each, the names its
  kept probes list, and the `continuity-mapping/0.2` over every chained pair and every hit of a kept probe,
  issued. Every `continuity-mapping/0.1` of the holder still under way is failed by the engine
  (`failed(task-expired)`, envelope and history kept, a `delivery.status` event) and its mapping duties leave, in
  the opening step before the start. The probe goes out once more on every head opened with
  a candidate that keeps no probe of its counterpart, eight heads an hour. No relationship, contact or head moves
  by the start; two relationships with one person become one when a mapping is verified, without a new meeting.
  The start also takes a state without tuples that still holds what the earlier rule left after a departure.
- `Applied.close`: a transition names documents of the holder that end with it, and the engine fails them in
  the commit. Which transition may end what is a rule of the commit: an opening step ends only a mapping 0.1,
  and `trust.depart` only the mappings 0.2 of the pairs that went.
- `ContinuityDuty.from` (codec 16, optional): a probe duty whose probe goes out once more names the first
  sequence that fulfils it. The acknowledgement of a probe sent before is recorded and completes nothing; the
  duty stands on a tuple that completed a probe before, and the tuple's probe state is not reset. **Codec 16** is
  codec 15 plus this optional field and the phase of `recognition` (above); codec 15 is read through a migration
  that sets the version and the phase (`MIGRATIONS[15]`), and a codec-15 state that carries the field is refused as a shape error. Fixtures
  `test/fixtures/state-v16*.json`, schema `schemas/holder-state-v16.schema.json`.
- The rules of the commit (`transitionViolations`): a register begins empty on a fresh state or as the start the
  state before gives (tuples, kept candidate lists, chained pairs and their heads, tuples gone, which kept
  probes are named, an own anchor for every tuple), writes no relationship or contact, and leaves no mapping
  0.1 under way and no duty of it standing.
- A duty of a kind this library knows in a version it does not is another library's and stays the record it
  was: the acknowledgement and the failure of a probe, the projection of the relationships and the register's own
  duty neither read, rewrite nor remove one that stands under their id. The start leaves such a duty in the place
  of a mapping duty as it is; where one stands under an id the start needs (the probe duty of a head that is to
  probe once more, the duty that hands the mappings over) the start is not made and stays pending. The rules of
  the commit refuse a start that rewrites a duty the codec does not know.
- The time an act names to come back (`nextDueAt`) counts the retention of the documents it closed.
- A holder that keeps the recognition register no longer runs what the earlier rule left behind
  (trust-protocol#271, step 4b-3c c-2a). A `continuity-mapping/0.1` it completed before and that is delivered
  again is refused as a fresh one is (`unknown-type`, stage 6): nothing is released from the cache for it and no
  answer becomes due; a task type whose handler does not take it on the state (`applies`) is refused the same way
  when the document is a known one. What was earned before stays: the acknowledgement in the cache and an answer
  already due are still with the transport. A duty of the mapping 0.1 ends at its next run and issues nothing, an
  acknowledgement of a mapping 0.1 completes its delivery and aligns no tuple, and one that fails is not made due
  again; nothing is prepared for one (no key asked, no entropy drawn). A mapping 0.1 still in the outbox is tried
  again as any document is.
- A document refused because its arrival tuple no longer leads is a sign of life all the same, where its handler
  proves it the counterpart's (trust-protocol#271, step 4b-3c c-1b; a holder that keeps the recognition register).
  Two sides can lead different tuples of one relationship for a while, and then each refuses what the other sends
  (RLTP-TRU-6240): with both pairs at rest, nothing would wake either. The refusal stands: no acknowledgement, no
  cache entry, nothing of the document is taken. `TaskHandler.evidence` proves the document alone and says how
  fresh it is by what its proof covers: a message by the time it was sent, a probe by its sequence, which the tuple
  closes (`probeIn.lowerBound`) so that no further chunk of it counts. `HolderModule.alive` takes the sign of life
  in the transaction of the refusal, and the refused result names the time to come back (`nextDueAt`). It may
  write the recognition register, the duties and the relationships and nothing else; where no module heeds a sign
  of life on the state (`heedsAlive`: a holder whose start is pending), the refused document is not proven at all.
- The freshness of a sign of life no longer reads a document's `issuedAt`, which the MAC of a body does not cover:
  a message taken counts by its `sentAt`, an acknowledgement by its `issuedAt` (its proof covers the document), and
  every other type counts where its handler took something new (`accepted` is told so: a handler may take the same
  document again after its cache entry went and change nothing, as the profile of the revision held, and that is
  no sign of life a second time).

- Internal: a private test format of a holder state in a `RecordStore` (`src/rows-format.ts`: the canonical text in
  chunks, a strict head, versioned loading against prepared stocks); nothing in the library uses it yet.
- Internal: the write request of that test format (`src/rows-write.ts`: one `write` with the changed chunks, an attempt
  row and the head listing it, capacity refused before any adapter call); a new entropy purpose `store.writer` for the
  writer mark of an opening. Nothing in the library calls it yet.
- Internal: settling an attempt of that test format (`src/rows-settle.ts`: an attempt landed when its row and its
  listing in the head stand under one token, is absent when neither does, and is a contradiction otherwise; a writer
  deletes only attempt rows whose outcome it knows and carries every other).
- Experimental, test stocks only: `createRowsHolder`, `createRowsEngine` and `rowsStock` in `./testing` run a holder
  or an engine on that test format in an `InMemoryRecordStore` the factory creates itself (opening with one `create`
  and the lock, reopening, both write paths, settling an `unknown` by its attempt). A stock that is not of the format
  is refused before any change; a stock found damaged later locks the engine (`InfraError('store-damaged')` for
  every later call); a commit larger than a record store carries is `InfraError('store-capacity')`, before the
  store is called. `createHolder` and `createEngine` take a `store` as before and now refuse a `records` member.
- Experimental, test stocks only: `moveToRows(stock, { entropy })` in `./testing` moves the one value of a stock
  `rowsStock()` made (written through its old port) into the rows test format, as an explicit call before an
  engine is opened (`src/rows-move.ts`). The old value is decoded and migrated, its canonical text staged in pages
  of one commit each, read back under the last stage's token and compared, then activated with the head, the lock
  and one attempt of the mover; until the activation the old value stays in force, and the activation's success
  is the move's (writes on the stock after it are no fault). A `moving` stock at entry is refused. After a conflict
  or an unknown outcome the call decides again from the head: it begins again on the new old value, and discards
  only rows of its own accepted stage chain, never by an id read from the stock. Of two movers at most one
  reports `moved`. The result is a value (`moved`, `already`, `refused`, `busy` after a bounded number of fresh
  starts, `fault`); `refused` and `already` mean the call changed nothing, and after a commit of it that was
  accepted or may have been, the same outcome is a `fault`. `createRowsEngine` keeps refusing a `legacy` or
  `moving` stock.
- Experimental, test stocks only: `clearMove(stock, { expectedMovingVersion, predecessorEnded: true })` in
  `./testing` clears a move whose mover has ended (`src/rows-clear.ts`): only the stock observed `moving` at
  exactly that version, only if its old value decodes, page by page on the version each discard returned. It
  stops at the first conflict, failure or unknown outcome and says whether anything may have changed, and a
  successful final discard ends it. The statement about the mover is bound to the observed version: a token
  cannot establish that a mover has ended.
- Internal: the engine's persistence prepares a commit with waits where it needs them (the rows format's digest and
  its check of a fresh attempt); the one-value store is prepared as before, with no wait between `check` and the
  commit.
- Internal: `resume` copies the effect cache only where it re-offers an acknowledgement or ends one at the horizon,
  and no longer canonicalises the whole cache twice to learn whether it changed; held and not yet due
  acknowledgements cost nothing in the size of the stock.

- A holder whose recognition register carries a chain of the earlier rule follows it (trust-protocol#271, step
  4b-3c c-1a; the start brings such a chain into the register). The verified
  acknowledgement of the own mapping makes the relationships follow the register in its commit, as a mapping
  verified does: over a chained pair the two tuples become ends, and the one of the higher rank leads, with what a
  head that moves owes. Fixed: where the projection opened a duty (the probe of a tuple that comes to lead and never
  completed one), it wrote the duty into the state and handed it to the engine as well, which refused the commit
  (`duty … already exists`); the duties a projection opens are in the state alone (`Projected.opened` names them).
  The rules take a register with a chain that was upgraded; a start that was not upgraded stays refused, and a
  chain head is an end of a chained pair.

- Internal: the engine reads, opens, commits and settles its state through one private seam (`engine-persistence.ts`,
  not exported) whose only implementation is the store port as before; the store calls are unchanged in number and
  order, pinned by `test/engine-store-calls.test.mjs`.

- A tuple no longer carries the list of its candidates (trust-protocol#271). The candidates of a tuple are the tuples
  that led the holder's relationships when it was opened; kept as a list in every tuple, and again in the
  recognition register, the stored state grew with the square of the number of contacts. They now follow from the
  holder's openings (codec 15, below), read with `candidatesOf(state, tuple)`. A holder writes no
  `priorCandidates` into a tuple it opens (that is the list of the earlier rule's flow, which does not run), and
  its probe names the candidates by the openings: its state grows with the number of
  contacts. A tuple opened before codec 15 keeps its list, and the
  list holds wherever one is there. New rules: the openings say who leads, an entry never leaves and its past never
  changes, and a tuple new in a commit has as candidates the tuples that led before it.

- **Codec 15:** the holder keeps its openings, `state.openings` (`trust/openings.ts`): which tuples led its
  relationships, counted in openings (`count`, and per own pair label the bounds of its stretches, `led`). A tuple
  opened from codec 15 on keeps no list of candidates (`Tuple.candidates` is optional); they follow from the
  openings. The recognition register keeps no list for such a tuple either: an entry of `facts.candidates` it holds
  names a tuple of `facts.tuples`, and not every tuple has one. `MIGRATIONS[14]` gives every tuple held a number, in
  the order of its own pair label, and a stretch, open where the tuple is not deactivated, closed where it is; the
  lists stay as they are. Fixtures `test/fixtures/state-v15*.json`, schema `schemas/holder-state-v15.schema.json`.

- The engine parses the state once per commit instead of twice (internal): the tree its encoding parsed and
  validated becomes the decoded state of the new version, instead of parsing the stored text again.

- Experimental: `RecordStore`, a storage port of rows under text keys behind one head that carries the
  compare-and-swap, for the engine to write through in a later step (nothing in the library uses it yet; the
  one-value `Store` stays the engine's port). With `RecordStoreError`, `RECORD_LIMITS`, the checks of a request
  (`recordCommitRequest`, `recordGetRequest`, `recordScanRequest`, `recordKindFits`) and `recordTextBytes` in the
  root. `RecordStoreError` has three codes: `failed` (nothing written, a later commit can succeed) and `unknown`
  for a commit on a sound stock, and `damaged` for a stock the store cannot stand behind (a head without the lock,
  the lock without a head, rows without either): `readHead`, every read and every commit reject with it and
  nothing is written. In `./testing` the reference `InMemoryRecordStore` (connections on one stock, the old port on the same
  stock, fault plans, barriers, damage) and the suite `recordStoreContract` for adapter authors, which reports a
  case it cannot drive as skipped. 27 deliberately wrong adapters in the tests each fail the suite at the
  comparison that holds the promise they break.

- The pair register no longer has the event `unaccepted` (trust-protocol#271, step 4b-3b-3). No holder called it. A
  duty to send a mapping that arose from a hit alone does not end at the end of acceptance of the act that
  introduced a tuple: it ends with the pair's term, and a sign of life, a new hit or a verified mapping take it up
  as for any other pair.

- A holder that keeps the recognition register lets the address keys go that recognition no longer needs
  (trust-protocol#271, step 4b-3b-2). It kept the key of every tuple of its register without end; now the tick keeps
  what `keysKept` names (`trust/recognition-keys.ts`): a tuple that no longer leads keeps its key while a tuple of
  another relationship names it or it that one as a candidate, while a mapping over it is owed, and one term (90
  days) after its last pair ended. The tuple whose key the tick makes a tombstone is counted as gone in the register
  in the same commit, and the probe it kept goes with the key; its candidates stay. A tuple that leads keeps its key as before, so the contact and what the two send each
  other are untouched. What this leaves: where the counterpart's last acknowledgement was lost, the counterpart may
  hand its mapping over once more after the key went; it is no longer taken, and the counterpart's pair stays at
  rest.
- `HolderModule.released(state, rkids, when)`: the tick runs it after the address retention, in the same commit,
  with the rkids it just made tombstones (a member key that left without one is not among them). The hook writes
  neither the addresses nor the effect cache; the engine refuses a state that does.

- A holder that keeps the recognition register takes a document of the counterpart as a sign of life
  (trust-protocol#271, step 4b-3b-1): a task it took as `unique`, or a verified acknowledgement of an own document,
  on a tuple of the register. A pair that rests and has a tuple in the relationship of that tuple is handed over
  once more, at once or one day after the permission before; a duplicate and a refused document are no sign of
  life, and neither is a document issued no later than the one that last woke the pair or noted an attempt for it:
  the pair record keeps that document's time as `sign` (codec 14), apart from the holder's own clock, and the
  event `life` of the pair register takes `issued`. One document wakes a pair once, whatever the two clocks say of
  each other; a document issued more than a day ahead of the holder's clock is no sign of life, so the time kept
  is never further ahead than that. So two holders whose mappings were lost for longer than a pair's term, on both
  sides or on one, unite when one of them next hears from the other, without meeting again. A task that arrives on
  a tuple the holder no longer leads is refused as before and wakes nothing.

- A holder that keeps the recognition register hands its mapping over (trust-protocol#271, step 4b-3a-3b-2): two such
  holders that met twice end with one relationship and one contact on both sides, led by the tuple of the same
  encounter, in whatever order each booked the encounters. The duty `recognition` seals every mapping that is due as
  a document `continuity-mapping/0.2` on the tuple it travels on and writes the hand-over in the same commit; the
  verified acknowledgement proves the pair; a failure Delivery reports, or a document the outbox let go, frees the
  pair for another hand-over, one day after the last at the earliest. The duty stands while a reading is owed or a
  mapping is to be handed over, with the time where that is later (`dueAt`), and ends when neither is. A pair not
  acknowledged within 90 days rests. A state of 0.51.0 that took a hit on
  and handed nothing over is taken up by the tick, which sets the duty. New rules: a document a pair has under way is
  in the outbox (state), and no commit leaves a mapping to hand over without the duty.

- A holder that keeps the recognition register reads the probes it keeps (trust-protocol#271, step 4b-3a-3b-1). The
  held tuples a counterpart's probe names are written into the register in the commit that completes the probe; a hit
  the rule admits is taken on there, with the holder's `continuity-mapping/0.2` issued and kept: it names the entry of
  that probe, never an own anchor in clear. A tuple opened later owes a reading: the duty `recognition` (a kind the
  codec keeps as it finds it) reads the kept probes again with the new tuple's keys, across a restart, and ends when
  it has. A kept probe let go after 90 days takes the register's names of it with it, in the same commit. The pair
  register has the event `read` for this: the names the holder gives for a tuple replace what the register held for it
  (also where it held none: a probe kept by 0.50.0 or 0.51.0, which named none), then it reads; no term begins anew
  and no lapsed pair comes back.

- A holder that keeps the recognition register takes `continuity-mapping/0.2` (`trust/recognition-wire.ts`;
  trust-protocol#271, step 4b-3a-3a). The mapping is checked by `checkMapping` against what the register holds; every
  refusal is one (`validation-failed`, RLTP-TRU-6945, no acknowledgement). One that verifies unites: the commit writes
  the register, the own anchors the preparation found missing, the own mapping in answer, and the relationships as the
  register groups the tuples, the one opened first staying, led by the tuple of the highest rank among the ends of
  proven pairs (the order of record anchors). The mapping may arrive on a tuple that does not lead. The answer is
  issued and kept. Such a holder keeps the address key of every tuple
  its register counts as there, and of the requests of one relationship only the newest can be confirmed
  (`standingRequest`), on the tuple of its record, leading or not. A holder whose start is pending answers
  `unknown-type`.
- **Codec 14:** the profile `x-own-log` has a version 0.2 beside 0.1, and the stock holds records of both. A record
  of 0.2 says the same two things as one of 0.1 in another encoding: other member names (`type`, `community`, `prev`,
  `by`, `claims`, `proof`), other kind names (`admit`, `sent`), the lifetime as `expiresAtMs`, and signed bytes that
  begin with the version and a line feed; so it has another id than a record of 0.1 that says the same. A record
  names its parent by the parent's id, whatever version the parent is of. `read` takes both and gives one form
  (`OwnRecord`, in the names of 0.1, with `v` the version it came in); `signRecord` signs in the version the draft
  names and returns the record as it travels (`OwnWire`: of 0.1 the read form, of 0.2 `OwnRecord2`); `wireOf` gives
  that form of a read record. New exports of `./own-log`: `OWN_LOG_2`, `OWN_LOG_VERSIONS`, `wireOf`, types
  `OwnRecord2`, `OwnWire`, `OwnLogVersion`, `Related`, `SentStatement`.
- Records, statements, acts: two records with the same signing device and content are one statement, said twice;
  two grounded statements of one act of a device contradict each other. `relate` answers `devices[key].admits` (the
  records of one admission, a list), `sent[].records` (the grounded records of a statement, a list) and `acts`
  (every act with its statements); `judge` answers the first two in the same form. Where a signature could not
  be verified at all (the verification itself failed) nothing is known of the record, and every entrance says the
  same: `standsAlone` gives the fault `{status: 'unchecked'}`, `judge` that verdict, `takeOwn` the outcome
  `unchecked` for a piece handed in (not kept; hand it in again) and for a piece read again (it stays).
- `ownSent()` has one row per act of a device (`device`, `act`), no longer one per record: how the act stands, the
  document of its assigned statement (`contactId`, `digest`, `expiresAt`, absent where no statement is assigned
  to the act), `envelope` (of that statement), `bound`, `acknowledged`, and under `statements[]` each statement
  with its records (`id`, `v`, `parent`, how each stands by itself). `devices[].admits` is a list;
  `unreadVersions` counts the pieces kept unchecked by version.
- Event `own.assignment` is of one act: `{device, act, digest?, stands, bound, acknowledged}`, one per act whose row
  changed. A record that says again what another said changes nothing and says nothing. The form of codec 13
  (`{digest, record, …}`) is not written; a journal of codec 13 holds it, and it stays readable there and after
  the migration (`replay` answers it as it was journaled).
- Reading again: what a holder of 0.50.0 kept unchecked (`raw:`), a record of 0.2 among it, is checked by every
  `takeOwn` of this library, one with nothing handed in too, before what is handed in. A record goes into the stock
  under its id, unchanged, of the time of that act; one the stock holds already leaves as a copy; what is no record
  (form, community, signature, founder) leaves the stock; where the stock is at a limit, or the check could not run,
  the piece stays. The invariants hold every commit to this: an unchecked piece leaves only by the `own.take` whose
  result names it, a record only with its original under the id named, a piece of a version not read never. A piece of a version still not read stays as it is. `TakeDetail.reread` (`RereadOutcome`, a new
  type export) says what became of each.
- A named limit: an acknowledgement that waits for its sent record (`ACK_LIMITS.waitMs`) stays where the holder
  takes a **checked** sent record naming it within that wait. A piece kept unchecked extends nothing: a record read
  again counts from the time it was checked, so an acknowledgement whose wait had passed by then has gone or goes,
  whether or not `tick` ran in between.
- `MIGRATIONS[13]` sets the version and gives every pair record of the recognition register `sign`, null. A codec-14
  state with a pair record written by a build before this field (none was released) is not read. Codec 14
  reads under a record id records of 0.1 and 0.2 (codec 13: of 0.1
  alone), and under `raw:` canonical JSON within the bound of a record naming a version of the profile other than
  0.1, as codec 13 does, whether or not this library reads that version. Fixtures `test/fixtures/state-v14*.json`
  (the transport fixture holds records of both versions, a piece of 0.3 and an assignment of the new form) and
  `test/fixtures/state-v13-lib-0.50.json` (a state the published 0.50.0 wrote, its stock with pieces of 0.2 and 0.3
  kept unchecked), schema `schemas/holder-state-v14.schema.json`.

## 0.51.0

- `Holder.views()`: every view from one read of the store, all at one commit (`HolderViews`, a new type export).
  Its methods (`contacts`, `contact`, `prompts`, `inbox`, `profile`, `sharedConnect`, `groups`, `pendingJoins`,
  `deliveryStatus`, `logins`, `ownSent`, and the asynchronous `groupProvenance`) answer as the single reads do on the same
  state, evaluated when called and without another store read; the object stays at its `commitSeq` after later
  commits. The object and all its answers are deep-frozen, `sharedConnect`, `logins` and `groupProvenance`
  included. The single reads are unchanged.

## 0.50.0

- **Codec 12:** the state may carry `recognition`, the pair register of `trust/pair-register.ts` with the own pair
  anchor of each tuple it holds (`RecognitionState`). No act an app runs writes it yet (trust-protocol#271;
  the next entry says what a holder does with a state that carries it); `recognitionOf` and `withRecognition` (`./internal`) read and set it. The codec checks its
  form closed: every field of the facts, the rest and a pair's record, the sets sorted, a pair two different held
  tuples in canonical order, the lists naming held tuples and pairs taken on, a start carried over in the form of
  `carriedOver`, and the record's bookkeeping (what rests has an open record, a later waking only on a resting pair,
  a document once in the register, `tried`, `answered` and `held` together with what they belong to); `closed` and
  `flight` together are valid. `MIGRATIONS[11]` only sets the version; codec-11 states decode as before. Fixtures
  `test/fixtures/state-v12*.json`, schema `schemas/holder-state-v12.schema.json`.
- A holder whose state carries `recognition` keeps the register (`trust/recognition-holder.ts`; trust-protocol#271,
  step 4b-3a-2b). Nothing but the testing command `recognition.begin` (`./testing`)
  writes the field, and only on a fresh state, so no holder an app runs is touched. Such a holder enters every tuple it opens into the register
  in the commit that opens it, with the heads it has then as the tuple's candidates. It does not take
  `continuity-mapping/0.1` (failed `unknown-type` at stage 6, no acknowledgement, through the new `applies` of a task
  handler), matches a completed probe against nothing, issues no mapping and chains nothing: it recognises nobody yet,
  every relationship keeps the tuple it opened with. `trust.depart` is refused as `recognition-held` (new). The
  invariants hold the register against the relationships in every state and every commit. The refusal to open a
  state with the field (`recognition-unsupported`) is gone with this; that code was in no release.
- Codec 12: a tuple of the register may have no anchor yet (`anchors` names tuples of the register, not every one);
  the first step that has a tuple's keys writes it.
- The engine reads a store snapshot's version first: under the token it decoded last, the snapshot's state is not
  read at all, so a store that forms the state on access (a getter, `ports.ts`) parses nothing on such a read.
- After its own commit the engine takes the state it wrote under the new token, from the canonical text it
  encoded (`decodeEncoded`, internal), instead of decoding the stored copy again on the next read.
- **Codec 13:** codec 12, and the holder keeps the own devices' stock, `state.own`: the records of the profile `x-own-log` as they
  came (`records`), the original envelopes (`envelopes`), that the counterpart acknowledged a document this holder has
  no outbox item of, as facts under what each acknowledgement was judged on (`acks`), and the digests of the outbox items adopted before this codec
  (`legacy`). Nothing derived from the stock is stored. `MIGRATIONS[12]` adds the empty stock and names every adopted
  outbox item of codec 10, 11 or 12 in `legacy`; the item stays as it is, and no record is ever matched to it. The codec
  loads a stock only where it reads: a stored record is a record of the version it names in its canonical form (of
  this profile under its id, of another version under `raw:`), an acknowledgement fact is kept under what it was judged on, and `legacy` is sorted and names every adopted item.
  Fixtures `test/fixtures/state-v13*.json` (the transport fixture holds a stock made by a run), schema
  `schemas/holder-state-v13.schema.json`.
- New act `takeOwn` (`own.take`, not human, experimental): takes records and envelopes in any order and any number
  of times, reads each once, and keeps what stands by itself (a record of another version of the profile is kept
  apart and grounds nothing). Refused `no-community` (no personal community) and `own-too-many`.
  `ActResult.detail` says what became of each piece handed in (`kept`, `duplicate`, `invalid`, `full`).
- A message another device of the person sent has **no outbox item** in this holder: the holder transports nothing
  of it, gives nothing up, and `resume`, `pendingTransport` and `report` do not know it. What the stock says of it is
  derived each time it is asked, a pure function of the stock and of the channels the holder holds at that moment:
  the stock binds a document to one sent record of an admitted device, with its thread, own receive key id,
  counterpart key, envelope, contact and lifetime, where the envelope is in the stock and the channel is one this
  holder holds for the contact.
- The acknowledgement of such a message: where the outbox holds an item under the acknowledged digest, that item
  decides alone, as before. Where it holds none and the stock holds an admission of a device, a MAC-form
  acknowledgement is judged against the arrival tuple (issuer the tuple's counterpart anchor, MAC under the channel
  key of the arrival key and the tuple's counterpart key). It is then a document of the counterpart accepted on that
  tuple (the tuple is ready from it, as from any), whether or not a sent record names its document yet. Before the
  stock holds an admission a holder receives as before.
- The fact kept of it is what it was judged on and nothing else: the document, the thread, the own receive key id
  it arrived on, the tuple's counterpart key and the issuer, with the time of the last acknowledgement judged on
  exactly that. Two acknowledgements judged on the same are one fact, whichever came first; the acknowledgement
  document is not kept. The fact is kept in the commit that completes the receive; where it cannot be kept the
  receive answers `failed(rate-limited)` at stage 9 and nothing completes.
- `ACK_LIMITS`, each of one own receive key id, so that what one counterpart acknowledges takes no room of
  another's: a fact counts while a sent record of the stock names its document on the channel it arrived on, the
  record taken no later than 30 days after the fact; named by none, it waits 30 days and then goes (tick). Eight
  facts wait per channel; eight are kept per document a record names on that channel.
- `OWN_LIMITS` bounds the stock: records and their bytes, records of another version and their bytes, sent records
  whose admission is not in the stock (`pending`), envelopes and their bytes, envelopes no sent record names
  (`loose`), and the pieces of one call. A piece over a limit is not kept and says so; nothing is dropped to make
  room.
- New view `ownSent()`: per sent record its device, act and document, how it stands among the others (`stands`),
  whether its envelope is there, whether the stock binds the document to it on a channel this holder holds
  (`bound`), whether the counterpart acknowledged the document on the thread and channel of that binding
  (`acknowledged`), and the document's lifetime as the sending device set it (`expiresAt`); the documents adopted
  before codec 13 with the status of their outbox item while it stands (`legacy`); the number of records of another
  version.
- Event `own.assignment` (`stands`, `bound`, `acknowledged`): what a commit changed for one sent record, said by
  every act or receive that changes the stock, the contacts or the relationships (taking pieces, an
  acknowledgement, a merge, a departure) or the outbox as the transition leaves it (a delivery, a retention). Each
  can change back.
- `own-log` exports `standsAlone` (one record by itself) and `relate` (how the records of a stock stand to each
  other).
- Removed, experimental surface of 0.44.0 and of `own-log`: `adoptSentMessage` (`message.adopt`, type
  `AdoptInput`) and `adoptJudged`. No outbox item is adopted any more; `OutboxItem.adopted` stays readable for the
  items a state of codec 10, 11 or 12 holds, which are never handed out and end as any item does.
- What is equal whatever the order in which the same pieces and the same acknowledgements arrive, within the limits
  and the 30 days: the stock, the facts but for their times, and everything `ownSent()` answers; also across a
  change of the contacts in between. Stated limits: an acknowledgement that arrives before the stock holds any
  admission is refused as before; one that arrives when its channel is gone (the contact left) is refused, while
  one that came before stays a fact; and a document this holder sent itself that a sent record of another device
  also claims is acknowledged through its own outbox item, which the view counts while that item stands. While
  the holder still knows an acknowledgement by its digest (its effect-cache entry), the same one again is a
  duplicate: it is not judged again and changes no fact. Once that entry is retained, it completes again when it
  comes again, as the same fact of the later time.

## 0.49.0

- **Codec 11:** a contact may carry `petname`, the name this holder's person gives it: local, never sent, never a
  claim about the contact. `MIGRATIONS[10]` only sets the version; codec-10 states decode as before. Fixtures
  `test/fixtures/state-v11*.json`, schema `schemas/holder-state-v11.schema.json`.
- New act `trust.rename` (`holder.rename(contactId, name | null, opts)`, human): sets or clears the name; event
  `contact.renamed`; refused `bad-name` for a name `petnameOf` does not keep (NFC, trimmed, 1 to `PETNAME_MAX` = 64
  code points, no C0/C1 control, bidi formatting character (U+061C included) or line separator, and at least one
  visible character), `unknown-contact` otherwise. The same name again records
  nothing. `petnameOf` and `PETNAME_MAX` are exported, so an app checks its input field by the same rule.
- The contact view ranks the name it shows: `displayName` is the own name, else the verified profile's, else
  `statedName`, an unverified name from the ceremony card or from the introduction (the introducer's name for the
  contact, not the contact's own words), a stand-in until its profile arrives; `petname`, `profileName` and
  `statedName` name each source. An app does not present `statedName` as the contact's own statement.
- A merge keeps the survivor's name, else the first named entry's; a split leaves it with the remaining entry.
- Another app's party, which opens no contact (its credentials stay in the shared-connect enactment), is named the
  same way: `sharedconnect.rename` (`holder.sharedConnectRename(id, name | null, opts)`, human), the enactment's
  `petname` (codec 11), the view's `petname`, event `sharedconnect.renamed`; refused `has-contact` for an enactment
  that opened a contact (rename the contact), `not-complete` before it completed, `bad-name`, `enactment-unknown`.

## 0.48.0

- A responder that scanned the smaller rendering of an invitation (`compactLink`, no card) and then the full one
  of the same invitation takes its card: `sharedconnect.back` takes `link`, read with the library's reader (the card
  verified and bound to identity, handle and expiry), and `Responder.takeCard(read)` keeps it where the identity,
  handle and expiry are this enactment's and no card is held yet. The back-code then shows, and the contact opens
  without a carrier as with the full code scanned first. The card of another invitation, a card that does not
  verify, and the smaller rendering again take nothing (`no-card`). The card must agree with what the step
  machine already received (the acceptance names its anchor, an issue's card its key), and `takeCard` runs in the
  same queue as `receive`. The proposal stays as sent.

## 0.47.0

- `sharedConnect.compactLink(link, nowS?)`: the same invitation without the card, about a third shorter, so an app
  can show the full code at once and switch to the smaller one while its own wire for the invitation holds (one
  enactment, two renderings; a scanner of either proposes to the same enactment, only the full one gives a
  back-code). Read with the library's own reader and written again on the link's own origin; `null` where there
  may be no such rendering: no card, no relay a reader takes, a link that does not read or has expired. Pure, no
  change to the stored state. `sharedconnect.show` with `card: false` stays as it was.
- The engine decodes a stored state once per version: a store never reuses a version token (no ABA), so a read
  that finds the token it decoded last takes that frozen state again instead of canonicalizing, validating and
  freezing the stored JSON once more. Every view and every act reads the whole state, so before, the cost of each
  call grew with everything the holder keeps (in the WoT app about twenty reads per gesture).
- shared-connect: the answer to a proposal on a code already used is marked `{ spent: true }` under
  `org.real-life.rltp` (`RLTP_EXT`), in the propose 0.2 response's `ext` and in the 0.1 error's `details`, signed
  with the document. `isSpentDecline(doc)` reads the mark; the flow's `declined` event carries `spent`; the view
  `sharedConnect()` names the decline that ended an enactment, `decline: { spent, message }` (responder: the
  inviter's, `spent` where marked; inviter: its own person's, `spent: false`), read from the stored document. So an
  app can say that the code was used instead of naming a person who declined. A decline without the mark (another
  app) reads as a person's decline. `vectors/shared-connect.json` shows the marked form in `decline.spent`.

## 0.46.0

- shared-connect reads `vrc/relationships/propose/0.2` (registry #1624, after trustoverip/dtgwg-trust-tasks-spec#37)
  beside 0.1, and the ceremony definition names 0.2 for its `propose` step, as the registry asked on
  trustoverip/dtgwg-trust-tasks-tf#1611. A side answers in the version of the proposal it answers: in 0.2 the
  acceptance is the response `accept: true` with the pairwise identifier, and a decline is the response
  `accept: false` (no identifier, no `witnessed`, an optional `reason` of 1 to 1024 code points) instead of the
  `declined` error, which a 0.1 proposal still gets and which is read as a decline of either version. A responder
  proposes in `FlowOptions.proposeVersion` (`'0.1'` by default, while counterparts such as Keyring read only 0.1;
  berkmancenter/keyring-wallet#1799). New: `TASK_PROPOSE_02`, `PROPOSE_TYPES`, `isProposeType`,
  `isProposeResponseType`, `proposeTypeOf`, `responseTypeOf`, `declineMessage`, `SPENT_REASON`, type
  `ProposeVersion`; `propose()` takes the version as its last argument. A back-code of a 0.2 proposal adds `v=0.2`;
  one without `v` is a 0.1 proposal as before, one with another value is not a back-code.
- A proposal on a handle that is already spent is answered: the inviter's flow machine checks it as it checks the
  first one (the same link, live, signed by its sender) and returns a decline in its version, addressed to its
  sender (`SPENT_REASON`), with the event `refused` / `second-propose`; nothing of it is kept, and the first
  enactment is unchanged. Before, a second scanner learned nothing and waited until its link expired. The holder
  addresses every document it sends to the recipient the document names (one `sharedconnect.send` per recipient).
- `vectors/shared-connect.json`: the enactment runs on propose 0.2; new sections `decline` (the 0.2 decline and the
  response forms 0.2 forbids) and `propose01` (the 0.1 forms a reader still takes). `binding/shared-connect-stdio.mjs`
  takes `--propose 0.1|0.2`.

## 0.45.0

- `sharedConnectCarriage` (new namespace): `CarriageGate`, the decisions a transport adapter asks for before it
  acts on a frame of one shared-connect enactment, so that every adapter decides the same way. An enactment has one
  counterpart: the responder's is the link's `_from`; the inviter's is the sender whose proposal the flow machine
  took, pinned from the machine's own `proposed` event (or the holder's `sharedconnect.pending`, for an adapter over
  `sharedConnectReceive`) by `took(peer, result)`, so gate and machine never decide differently about it. The counterpart is taken at any time, also after the link expired; anyone else is a first
  contact, taken only by the inviter and only while the link is live (`_exp` plus `CLOCK_TOLERANCE_S`).
  `sender(vid)` reads the sender a frame names (did:peer:2; a did:peer:4 long form; a short form against the
  counterpart's long form or one of a first contact's frame that opened here, kept provisionally: at most
  `CARRIAGE_HELD_MAX` (64), least recently used first out, so nothing a first contact does keeps the counterpart
  out). `opened(peer, kind)` decides at one reading of the clock and answers an invite. `now()` is the enactment's
  one clock, `counterpart()` the counterpart as known so far; a gate made again after a restart is given it. The
  binding's inviter, responder and stdio sides ask the gate instead of keeping their own copies of these rules
  (#312).
- `sharedconnect.show` takes `card: false`: a code shown in person without this side's card. The code is about a
  third shorter (689 to about 470 characters with a name, QR version 18 to 14 or 15 at level L), for cameras that
  do not read a dense code. Its scanner then has no back-code (`no-card`) and the enactment completes by a carrier;
  each side's card still travels in its issue step. Anything but `false` keeps the card, as before, and so does a code that names no relay a
  reader takes (an empty list, an empty address, an unknown kind): its card is its only way back. Read with
  `assertion: false` (the messaging identity without the `.A` segment, 50 characters less), checked against Keyring
  and the Consensual reader on 17 December 2026.

- `@real-life/trust-protocol/own-log` (experimental; it may change or go without a major version, and no
  application should build on it yet): the private profile `x-own-log/0.1`, two signed records the devices of one
  person keep for each other. `device.admit`: the founding member of the personal community admits a device (its
  key, its key for agreement, an id, the pairing attempt). `message.sent`: a device says it sealed and handed out a
  message (act, contact, the document's digest, thread and channel, the hash of the envelope, its lifetime), signed
  by the device's key, its one parent the admission of that key. A record's id is the digest of the canonical bytes
  that are signed. `read` is the one way in (closed form, canonical bytes, at most
  `OWN_RECORD_BOUND` bytes with the signature; never throws). `judge(root, records)` is a pure function of the
  set: the same records in any order give each the same verdict (`valid`; `held` for a missing parent or another
  version of the profile; `conflict` where two admissions name one device id or key, or two sent records one act
  of a device or one document, and then neither has an effect; `invalid` with its reason), and a rendering whose
  signature does not hold takes nothing from one that stands. Nothing is remembered between calls. `adoptJudged` has a holder adopt (`adoptSentMessage`) every sent
  record with an effect whose envelope is at hand under the hash the record names, and hands on the earliest
  `nextDueAt` the holder named. With one seed on every device
  a signature here binds a record's fields and attributes it to a device; it proves no exclusive possession.
  Stated limits: a contradicting record that comes after the first had its effect adopts nothing more, and what
  the holder adopted stays, also as delivered; records handed in apart are judged apart; the caller answers for
  the root being the holder's own.

## 0.44.0

Codec 10: an outbox item may be adopted from another device of the same person.

- `OutboxItem.adopted` (`true`, or absent): the document was sealed and handed out by another device of the
  same person. This holder holds it to judge the counterpart's acknowledgement and never hands it out: `resume`
  does not re-emit it, `pendingTransport` and the answerable set do not name it, and a report of it is refused
  (`unknown-digest`). It is given up as any item is (the horizon counts from when it was adopted), and a valid
  acknowledgement makes it delivered, late after that. Set when the item is filed and never changed; an adopted
  item has one attempt and no retry time, and its history is `submitted`, then `delivered`, or the holder's own
  give-up and after that `delivered` late. No act names it among the documents it issued (a repeated act hands
  its documents out again); the codec refuses a state that says otherwise.
- `Holder.adoptSentMessage(sent, { when })` (`message.adopt`, not human), experimental: it may change or go
  without a major version. It files a message another device of the person sent (`AdoptInput`: the contact, the
  digest, the thread, the own receive key id of the channel, the envelope as handed out and the sender lifetime)
  as an adopted item; the holder cannot open the envelope and takes digest, thread and lifetime on the caller's
  word. The same document again changes nothing, and another under its digest is refused. The holder forgets a
  terminal item after its retention; the caller keeps its own record and does not ask twice. New refusals: `unknown-channel` (the receive key id is not a
  tuple of this contact's entry, or the envelope is not sealed to its counterpart key; the contact kept is the
  entry the tuple names, whichever tuple leads the relationship),
  `own-document` (this holder sent the document itself), `document-expired` (the sender lifetime has passed).
- The stored state is codec 10. A codec-9 state is read through a migration that changes the version alone.
  A state written by this version is not read by an earlier one (`codec-newer`).
- `schemas/holder-state-v10.schema.json` and the type `HolderStateV10` are published with the package.

- Another tuple of a relationship leads it (`lead` in `trust/unite.ts`, not used by the holder yet; trust-protocol#271,
  step 4b-3a-1): the head of a live relationship moves to another of its tuples, also to one that led before, and the
  tuple that led is deactivated. The relationship keeps its id, its place, its husks and the order of its tuples; the
  entry the leading tuple names takes its verifications and the class duties owed on it; no entry's anchor head changes.
  Two things a tuple that can lead again needs hold for every holder from now on: an open assembly dropped at a
  deactivation leaves what it was collecting as the tuple's lower bound (a later chunk of that delivery completes
  nothing), and the completion record of messages stays for its lifetime on a deactivated tuple (a tick used to drop it
  with the deactivation; RLTP-MSG-4340 lets it go earlier and asks for nothing).

- Which keys recognition holds, and the carrier entry of a relationship of several tuples (not used by the holder yet;
  trust-protocol#271, step 4b-2d). `holds` and `keysKept` (`trust/recognition-keys.ts`) read the pair register: a tuple
  keeps its keys while a mapping over it and one of its candidates can still be verified and no path of proven pairs
  joins the two, while its own mapping over a united or chained pair is owed or dormant, for the term of a bare hit and
  one more, and for one term after a duty over it ended or the counterpart's mapping was last verified; a pair with a
  key gone holds nothing. The table does not depend on whether or when the register was told the time. The pair
  register no longer keeps when a pair went to rest (`rested`): nothing read it. `unitedCarrierNonce`
  (`identity-state.ts`) picks the carrier-nonce entry for new registrations: that of the head's origin domain, else of
  the highest-ranking tuple whose domain holds one; generations of two domains are never compared.

- The start of the pair register for a holder that comes from the earlier version (`trust/recognition-start.ts`, not
  used by the holder yet; trust-protocol#271, step 4b-2c): `carriedFacts` reads a state of codec 9 in the words of the
  rule (the tuples, their candidates, each append of a chain as a chained pair, the chain heads, the tuples whose key is
  retired), `keptToName` lists the kept probes the holder has to name with its keys, and `keptNames`
  (`continuity-mapping.ts`) names them: the held tuples a kept probe lists, exactly where `hitEntry` has an entry. From
  the nine states two holders of the earlier version are left with, two registers come to rest with the same
  relationships and the same head on both sides, the state of trust-protocol#271 (`one-sided`) included.

- The pair register (`trust/pair-register.ts`, not used by the holder yet; trust-protocol#271, step 4b-2b): recognition
  over time for one holder as a pure transition over the rule of `trust/recognition.ts`. Per pair the start of its term,
  the counterpart's last verified mapping with its revision, the bytes of the own mapping with the documents it went out
  in, the sign of life with its gap, and when and why the duty ended. `plan` names the mappings an event takes on,
  `commit` writes only with exactly those issued; `due` says what may be handed over now; `dutyOf` reads the duty of
  table 6845 from the facts. Run against the fourteen traces of the model with one device per person.
  `afterTime` of the rule takes the pairs the time has passed for.

- The recognition rule (`trust/recognition.ts`, not used by the holder yet) follows the model through R14 (trust-protocol#271,
  step 4b-2a): a start carried over from chaining (`chained`, `chainHeads`, `gone` in `RecognitionFacts`; `groups`,
  `withUpgrade`, `reprobes`), the acknowledgement as a fact of its own (`withAcknowledged`; the head counts a pair with
  either fact, a path and a proven head need both), and what rests after the time passed (`Rest`, `afterTime`, `woken`,
  `sent`, `back`, `afterFreshProbe`; `outstanding` leaves resting pairs out, and pairs with a key gone since they were
  taken on). Checked against all 25 traces of the model.

- `continuity-mapping@2` as pure functions, not registered (trust-protocol#271, step 4b-1): the schema
  `visibility-continuity-mapping-2.schema.json` (exactly one of `entry` and `prior`), and in
  `dist/continuity-mapping.js` `issueMapping`, `hitEntry` (the `entry` of a hit, only if the kept probe
  carries it), `mapping2FormOk` and `checkMapping` (steps 1 to 6 of the receiver's check over a given
  candidate list, mutual candidates, pairs taken up before and held revisions; one refusal value for every
  step, the resolved pair with `new` or `repeat` on success). The holder still takes only
  `continuity-mapping/0.1`; vectors in `vectors/continuity-mapping-2.json`.

## 0.43.0

Codec 9: a tuple keeps its candidates as opened and the counterpart's completed probe.

- `Tuple.candidates`: the own pair labels of the tuple's prior candidates as they stood when it was
  opened, a sorted set that never names the tuple itself. It is written once and never changed; the
  candidate substitution rewrites `priorCandidates` and leaves it as it is.
- `Tuple.probeIn.kept` (`KeptProbe`, or `null`): the counterpart's highest completed probe as it
  arrived, its sequence (`probe`), the blinded values of all its chunks as a sorted set (`blinded`) and
  when its last chunk was taken (`at`). The next completed probe replaces it; a deactivated tuple keeps
  it. It leaves with the first `tick` more than 90 days after it completed (the key retention of Delivery §7);
  `null` before a probe completed and after it left.
- What is kept is the last completed probe, not everything a probe on the tuple ever named. The probe
  duty builds a retried probe from `priorCandidates` as the candidate substitution left them: where a
  prior was replaced between two probes of one tuple, the later probe blinds the head in its place, and
  the receiver keeps the later one.
- The stored state now holds the blinded values of a completed probe, which it dropped before. Whoever
  reads two stored states of one tuple that hold two probes sees which values both carry (the
  candidates; the padding is fresh), without a key.
- Nothing reads either member yet, and nothing on the wire changes.
- A completed probe adds its blinded values to the stored state: about 12 KB per chunk (256 values of
  44 characters; 12,076 bytes for the kept probe of one chunk in `test/fixtures/state-v9.json`).
- The stored state is codec 9. A codec-8 state is read through a migration that sets `kept: null` on
  every tuple and gives it as `candidates` what is left of its candidates: the label of every entry of
  its prior-candidate set, and of every held tuple whose counterpart anchor such an entry names in
  `replaces`, without the tuple's own label. Where the substitution put a chain's head in the place of a
  prior candidate, the head is named also where the tuple was opened before the head existed; a replaced
  prior candidate no longer held is not named. A probe completed before codec 9 is not kept.
- A state written by this version is not read by an earlier one (`codec-newer`).
- `schemas/holder-state-v9.schema.json` and the type `HolderStateV9` are published with the package.

## 0.42.0

A request to confirm an encounter is asked only while a confirmation would change something. Codec 8:
an encounter record says when the counterpart holds the own credential.

- `EnactmentRecord.outAcked` (`true`, or absent): the counterpart acknowledged the document that
  carried the record's own credential, a scanner's bundle or a displayer's counter-step document. It is
  set where a verified delivery-ack arrives and nowhere else: an adapter's `delivered` report marks the
  outbox item and leaves the record as it is. The outbox drops a delivered item after the retention;
  the record keeps the fact.
- The stored state is codec 8. A codec-7 state is read through a migration that changes the version
  alone; no record written before carries the member, also where its document was acknowledged then.
  A state written by this version is not read by an earlier one (`codec-newer`).
- A record with `outAcked` and no own credential (`out: null`) is refused by the decoder and by the
  schema: an acknowledgement needs what was acknowledged, and a credential issued later would otherwise
  count as acknowledged before its first ack.
- `schemas/holder-state-v8.schema.json` and the type `HolderStateV8` are published with the package.
- A displayer's `encounter-confirm` prompt opens with its record, on a fresh tuple of which nothing says
  yet whose relationship it continues. Once the continuity chained that tuple onto a relationship that is
  settled both ways, the sweep `encounter.deadPrompts` ends the prompt with the next `resume`: without a
  decision and without an event, like the prompt of a deactivated tuple. Before, every later meeting of
  two people who had confirmed each other asked again, and the answer changed nothing the views show. A
  decision that still names the prompt is answered `unknown-prompt`; one that arrives before the sweep is
  taken.
- Settled both ways, read over the records on the tuples of the relationship that belong to the
  prompt's entry: one holds the counterpart's credential, and one holds the own credential
  acknowledged (`outAcked`). So the request stays
  - where the own credential was not acknowledged: its document failed, is still on the way, or the
    adapter reported it delivered and no ack came. The counterpart is not known to be verified then,
    and the request of the later meeting is what repairs it;
  - for records written before codec 8, which carry no acknowledgement: such a relationship asks
    once more, and the accept of that request settles it;
  - under an entry that shows only the counterpart's credential, also where the relationship stands
    behind a second entry that is verified both ways (Trust 2145);
  - for a contact merged by hand into one verified both ways: a merge does not show that the two are
    one relationship.
- Nothing is issued for a record whose request ended this way: the scanner holds no credential of the
  displayer for that later meeting. `ContactView.verification` is formed per contact over all its
  records and stays `mutual`.


## 0.41.0

A lifting act on a contact can name the contact as its caller read it, and is refused while the contact
is made of something else.

- `ContactView.joined`: a mark of what the entry is made of. It changes when an entry is merged into
  this one (an alias more), a relationship is chained onto one of its (a tuple more) or leaves it, or
  something is joined into another entry that one of its relationships stands behind too (a chain
  behind two entries: a block is the relationship's, so it reaches both). Nothing a setting, a block or
  a document does changes it. It is a value to hand back, not to read, and it holds no history: an
  entry whose merged-in relationship left again has the mark it had before, and an act taken for that
  contact runs on it.
- The contact acts take it as `ifJoined` (`ContactActOptions`: `trust`, `untrust`, `pauseTrust`,
  `setClass`, `setGroupClass`, `block`, `unblock`; in the commands the input field `ifJoined`). An act
  that lifts (`unblock`, `pauseTrust(…, false)`, `trust`, a class or group class set to `on` or
  `default`) is refused with the new code `contact-joined` where the mark is no longer the contact's.
  The join is restrictive: the entry is blocked where one of the two was, a class is `off` where one
  held `off`. A gesture taken before the join did not see what it brought, and without the mark an
  `unblock` taken for one contact lifted the block the other brought in. An act that restricts
  (`block`, `pauseTrust(…, true)`, `untrust`, a class `off`) runs whatever the mark says: a restriction
  taken for either contact holds for the one they became.
- Without `ifJoined` every act runs as before.

## 0.40.3

After a second encounter was chained into the first, the counter-step issues on the record that can
take it, and the request nothing can accept any more ends.

- `counter(contactId)` chose the newest record of the contact (and its aliases) whose own credential is
  not issued, whatever the state of its tuple. With two records booked at one time it took the one on the
  tuple the chain append had deactivated and answered `tuple-deactivated`, although the later
  encounter's record could take the step. It now chooses a record the step can still issue on: first
  one whose tuple takes an issuance, then one whose issuance window is still open; among equals the
  newest, of two booked at one time the one on its relationship's active head. Where none can take it,
  the answer names why, as before (`tuple-deactivated`, `stale-issuance`).
- The `encounter-confirm` prompt of a record whose tuple a chain append deactivated stayed open, and
  accepting it was refused for good. A sweep (`encounter.deadPrompts`) ends such a prompt with the next
  `resume`; the commit that deactivates the tuple asks for that resume at once (`nextDueAt`). The prompt
  goes without a decision and without an event, as an expired prompt goes with `tick`; a decision that
  still names it is answered `unknown-prompt`. The record stays.

## 0.40.2

The address of a service is judged as text, by no URL parser.

- `locate` builds the origin of a service DID as text: `https://`, the host in lower case, the port the
  DID names in decimal (443 is left out). Before, the platform's URL parser wrote the origin, and parsers
  differ on a label in Punycode: `xn--a.example` was a service on Node 24 and none on Node 22 or in Bun.
  A label that begins with `xn--` is a label like any other now; whether a resolver takes it is the
  transport's to find out.
- `onOrigin`, and with it the check of `request_uri` (`readLink`), of `redirect_uri`
  (`checkRequestObject`) and of the way back in a service's reply: a URL is on an origin where its text is
  visible ASCII without a backslash, begins with the origin character for character, and then ends or
  goes on with `/`, `?` or `#`. What a URL parser would mend into the origin is refused: a host or scheme
  in capitals, `:443`, a tab or a line break inside, a blank in front, backslashes, `https:host`, a
  letter outside ASCII that a parser maps to an ASCII one (which parsers did not do alike).
- `readLink` answers `requestUri` as the text of the link, no longer as the URL parser writes it; the way
  back (`returnTo`) likewise. The `host` of a login request and of a kept login is the origin without
  `https://`.
- For a service that writes with this library: `createLoginService` writes its addresses from
  `locate(did).origin` and is not affected. Whoever calls the writers directly gives them addresses in that
  writing: `signRequestObject` and `loginLink` hold their result to the wallet's reader and now throw for a
  `redirectUri` or `requestUri` with a written `:443`, a host in capitals or any other form above (use
  `locate(did).origin + path`). `loginLink` no longer asks that a `requestUri` be written as a URL parser
  writes it: `/r/../x` is handed out as it is, and a fetch resolves the dot segments.
- `locate(did).logUrl` of a DID that names the port 443 has no port, like its origin (before, the origin had
  none and the log's URL had `:443`).
- `createLoginService` asks whether its paths are written as paths on a fixed host, not on its own.
- Not changed: the transport hands the fetch a parsed URL and keeps its own host check; a host an engine
  cannot parse is a fetch that fails. A `watchers` entry of a DID log is still read by the URL parser.

## 0.40.1

- `checkRequestObject` refuses a Request Object whose claims nest deeper than 32 levels, the bound an ID
  token's claims have (`checkIdToken`). Before, the claims were frozen by a recursive walk, and whether a
  deeply nested request was taken depended on the depth of the engine's stack: the same signed request
  could be taken by one wallet and refused by another. Found by the oracle of `conformance/login.mjs`.
- `readLink` reads the fragment of the outer link with the profile's own form reader, the one the body of
  the wallet's POST is read with (`readAnswerForm`): a percent sign that begins no sequence, or bytes
  that are no UTF-8, make the link no login link. Before, the platform's `URLSearchParams` read it, which
  mends both, and not alike on every engine: on Node 24 a character outside ASCII followed by a broken
  percent sequence came out as another character. What a link says no longer depends on the engine.
- The vectors of the login live under `vectors/` (`login.json`, `login-keys.json`), with
  `login-cases.json`: what a reader takes and refuses, case by case. `test/login-cases.test.mjs` runs the
  library's readers over them.

## 0.40.0

The wire to the wallet, and the wallet against the service (`./login-service`, experimental).

- `receiveForm(body)` takes the body of the wallet's POST as it arrived
  (`application/x-www-form-urlencoded`) and answers `{ status, body }`, the JSON body as the wallet
  side reads it (`readReply`): 200 with `{}`, on the same device with `redirect_uri` (the way back
  on the service's origin, with the code as `response_code`); 400 with `error: invalid_request`,
  `error_description` (at most 200 characters), `did_log_result` where the log was judged and
  `held_version_id` with `stale` alone. An attempt that is not open, a state that names none and an
  instance made for another method are answered alike.
- `readAnswerForm(body)` reads that form: each pair decoded once, each of the four fields of the
  profile at most once, other fields decoded and left out; a percent sequence that is none and bytes that are
  no UTF-8 are no form.
- `paths.return` (`LOGIN_PATHS.return`, `/login/return`): where the wallet's browser returns to on
  the same device. It is checked like the other paths when the service is made.
- **`receive` is stricter:** an error answer is a code and nothing beside it. An `error` beside a
  token or a log, and an `error` that is no text or empty, are `refused` before anything is read
  (they were taken as error answers). A field that is `null` is there, not absent. An instance made for another method than the request named
  answers `misdirected` (it answered `refused`).
- `readReply` of the wallet side hands on a `did_log_result` only where it is one of the profile's
  four verdicts, and `held_version_id` only with `stale`.
- The library's own wallet side (`holder.login`) runs against `createLoginService` in
  `lib/test/login-end-to-end.test.mjs`, on both ways, and the vector of the test bench is read from
  the service's side.

## 0.39.0

Handing the admitted login to the browser (`./login-service`, experimental).

- `collect(attempt, { binding? })` (the browser that waits on another device) answers `login`
  (`did`, `versionId`, `name?`, `picture?`), `pending` (with the notice of a cancellation),
  `refused`, `blocked`, `gone` or `unknown`. `redeem(attempt, code, { binding? })` (the browser on
  the same device, with the code of `receive`) answers the same but `pending`.
- A login is handed out at most once per attempt, in one step, which marks the attempt handed and
  keeps of the login only the identifier, its head and the time. The step asks with its own time
  whether the attempt is neither closed nor handed, whether the time holds (half-open: from the
  moment of the admission, included, to 300 s after it, excluded; 60 s for the code), and, of the
  verifier, whether the identifier
  still stands: contested or deactivated by then, the answer is `blocked` and the attempt is used
  up. After a closing that was written nothing is handed out.
- Only the call that is entitled changes anything: an id or a code that is not the attempt's,
  another way than the attempt's (`unknown`), another binding than the attempt's (`refused`) write
  nothing, and the login stays for the browser that began the attempt.
- `PICKUP_LIFETIME_MS`, and the types `Collected`, `Redeemed`, `HandedLogin`.
- `jcs` (and so every copy of a row and of a step's result) reads each member of an object once.

## 0.38.0

The answer of the wallet, and giving up an attempt (`./login-service`, experimental).

- `receive(answer)` takes what the wallet posted (`state`, `id_token`, `did_log`, `error`) and
  answers `admitted` (on the same device with the `code`), `acknowledged` (an error answer for an
  open attempt), `refused` (with `didLogResult` where it was the log that was judged, and
  `heldVersionId` with `stale`), `closed` or `unknown`. Only a login the verifier admits ends an
  attempt: in the verifier's one step, which spends the nonce, the attempt is marked admitted with
  the identifier, its head, and name and picture by the rule of `givenOf`. Whether the attempt is
  open is asked in that step, before anything is judged: for an attempt that is not open nothing is
  judged, kept or spent, and a state that names no attempt ends at the first read. A refused answer
  leaves the attempt and its nonce open.
- `forget(attempt, { binding? })` closes an attempt for the browser that began it (with the binding
  it began it with, where it has one): `forgotten`, `refused` or `unknown`. From that step on
  nothing is admitted for it and its request is not served.
- One rule says when an attempt is open (not closed, not admitted, within its window), asked with
  the time of a step by the fetch of the request, the answer and the notice of a cancellation.
  **`requestObject` no longer serves the request of an admitted attempt.**
- The ids of an attempt (`state`, nonce, request id, attempt id, code) are made from 16 fresh bytes
  and the attempt's serial together (their SHA-256 with the kind of the id, cut to 16 bytes; 22
  characters as before). Whatever the random source does, the ids of two attempts differ, as hashes
  of different inputs do: an old address, link or token names its own attempt or nothing. That no
  one can guess an id, and that it says nothing of the serial, rests on the random source as before.
- An attempt carries the method its request named, and an answer is judged under it: an instance
  made with another `profile` judges nothing of that attempt. A profile is taken once, when the
  service or a verifier is made (`createVerifier` as well): its `did`, `method`, `family` and
  parameter names are those of that moment. Its `syntax` check stays the caller's function, called
  on the caller's object. An attempt written by 0.37.0 carries no method and is no attempt of this
  version: it is not served, answered or closed (`null`, `unknown`), and runs out within ten minutes.
- What a refusal says is text a store can carry, whatever the answer carried (a reason may quote
  it): a lone surrogate in it is replaced.
- `CODE_LIFETIME_MS`, and the types `WalletAnswer`, `Received`, `Forgotten`.

## 0.37.0

The start of an attempt (`./login-service`, experimental).

- `createLoginService` takes four more options (`profile`, `random`, `appLink`, and optionally
  `name`, `paths`, `limit`) and has three more calls. **This changes how a service is made**: the
  three new options without a default are required.
- `start(mode, { binding? })` answers `started` (with `attempt`, `link`, `requestUri`, `state`,
  `expiresAt`), `full`, `deactivated`, `invalid` or `unsettled`. One attempt is one signed request
  with its own `state`, nonce, request id and attempt id, kept as four rows that are written in one
  step or not at all. What makes an attempt this attempt is its serial, counted in the store with
  the reservation of its start (it rests on neither the random source nor the clock): the nonce is
  owned by `attempt/<serial>`, and a later step acts on a row only where it carries that serial. For any number of instances on
  one store: the step that created the attempt held the very log the request was signed under, at a
  time that log verifies at and the window holds at. Within one instance a start never runs beside
  a key change, the deactivation, an opening or a sweep (starts run beside each other), and the
  clock is asked again as the last thing a start does: a link that goes out is one a wallet can
  fetch at that reading. An attempt created too late is closed and the start tries again, at most
  three rounds.
- The starts are bounded (`limit`, 10 000 unless said otherwise) by a reservation in one row before
  anything is signed: for a clock that does not go back, at most `limit` reservations in any 300 s.
  A start beyond it answers `full`.
- `requestObject(requestId)` answers the signed request while its attempt is open, else null: the
  rows and the clock are asked together, in one step that writes nothing; whatever is asked for,
  nothing is written. `sweep()` removes the
  service's rows that have run out.
- A service whose addresses a wallet could not use, or whose request would be longer than a wallet
  fetches, is refused when it is made. `signRequestObject` refuses a request longer than
  `LOGIN_LIMITS.requestBytes` before the signer is asked; `requestLength` says how long one would be.
- `LOGIN_PATHS`: where the answer and the request live on the origin of the service's DID unless
  the service says otherwise.

## 0.36.0

The service's own identifier (`./login-service`, experimental).

- `createLoginService({ did, keys, now, store })`: the did:webvh log a service logs people in under,
  kept in one row of the service's `LoginStore` (`login/<client_id>/self`, never swept). The DID is
  given: the operator writes the first entry with `create` of `./did-log` and hands it to
  `open({ log })`, which installs it where no log is kept; later the log kept holds, and a log
  handed in must be that log or a beginning of it. `open` holds the service's keys against the head
  (`keys.auth(n)` the one login key, `keys.update(n)` the update key, `keys.update(n + 1)` the
  commitment) and throws where they differ. A head that is not deactivated is taken only where the
  service can use it: its one login key is `<DID>#key-1` (the key a wallet reads a request by) and
  its document is one a key change can continue. A log whose head fits more than one number of the
  keys (a provider whose keys repeat) is not installed: opened on an empty store, a log is continued
  with the same keys as in the store it came from. `didLog()` answers the log as it is served (JSON
  Lines).
- `rotateKey()` and `deactivate()` continue the log through signing capabilities (`ServiceKeys`:
  `update(n)`, `auth(n)`). Each is built on a reading of the row and published in a step that holds
  the row against that reading: of two changes built on one head, by two instances on one store,
  one is kept and the other answers `moved`; the log never goes back and never forks. A new head
  is published only where it verifies at the time of the step, and a signature is refused where the
  clock, asked as the key is about to sign, is behind the entries of the change (both `early`). What
  was served stays as it was served: new entries are appended to the text kept.
- What is kept is what a wallet fetches: a log is installed or published only within
  `LOGIN_LIMITS.logBytes`, and one that is not deactivated only with room left for its deactivation.
  A key change that would leave no such room answers `full`; `deactivate` still works.
- Within one instance `open`, `rotateKey` and `deactivate` run one after the other; once an
  instance has published the deactivation it calls nothing of the keys any more. Across instances
  this does not hold: an instance that read the head before another one deactivated may still sign,
  and what it signed is not published. A deactivated service is an end state: `open` and `didLog`
  work, `rotateKey` and `deactivate` answer `deactivated`.
- A clock handed to `createVerifier` or `createLoginService` answers a time a Date can hold (at most
  8.64e15 ms); another answer is a TypeError, and a step that reads it writes nothing.

## 0.35.0

The verifier of the service's side of a login, and the contract of its store (`./login-service`,
experimental).

- `LoginStore`: what a service keeps for logins as rows of JSON under text keys. An adapter has
  one task, `transact(keys, change)`: run `change` in one transaction over the rows named and write
  what it returns. Transactions that share a row run one after the other (also for a row that does
  not exist yet, and across connections); a store that runs `change` again writes what the run it
  commits returned; the rows land together or not at all; a transaction ends written, `failed`
  (nothing written) or `unknown` (`LoginStoreError`). `sweep(prefix, now)` removes the rows under a
  prefix that have run out, in the order of the transactions, and no row outside it. The adapter is handed no clock and no result: the library reads
  the clock and decides inside the transaction, in every run. `memoryLoginStock()` is the stock in
  memory.
- `checkIdToken` refuses a token with a claim that is no canonical JSON (a lone surrogate, for one)
  or that is nested deeper than 32 levels: what it hands on is kept in rows and copied.
- `loginStoreContract(open, { test, assert })` in `./testing`: the contract as a suite for a
  service's own adapter, run with two connections on one stock.
- `createVerifier({ profile, audience, now, store, random? })`: `issueNonce()`, `login({ log, token,
  nonce })`, `holding(did)`. A login is checked without state (the log with `verify`, the token with
  `checkIdToken`) and then decided in one step over the row of the DID and the row of the nonce, at
  the time of that step: `ok` (first contact, same head, continued), `stale` (with the head kept),
  `contested`, `invalid`, `unsupported`. A verified continuation, a fork and a deactivation are kept
  whatever the token says; the nonce is spent only with an admitted login; a first contact keeps a
  log only with an admitted login, and for an identifier the service never admitted nothing is kept,
  a deactivation neither. A contested identifier stays contested: nothing clears it,
  and beside the log kept the first branch that contradicted it is kept as evidence (further ones up
  to four, one place per branch); what continues the log kept is still kept. A token or a nonce that
  is no text never keeps the log from being read. `sweep()` removes the nonces that have run out.
  The rows of a verifier stand under its audience: services with distinct audiences that share a
  stock of rows share no nonce and no identifier, and each sweeps its own rows by its own clock.
  (Two verifiers of one audience on one stock are one service: they share its rows.)

## 0.34.0

A new entry point, `./login-service` (experimental): building blocks of the service's side of a
login, without a flow.

- `windowFrom(nowMs)`, `signRequestObject(options)` and `loginLink(appLink, clientId, requestUri)`
  write the window of an attempt, the signed Request Object (through a signing capability; `kid` and
  `client_id` from the verified log of the service's own DID) and the outer link. Each checks its
  result with the function the wallet side reads it by (`checkRequestObject`, `readLink`) and throws
  instead of handing out what that refuses. Refused before the signer is asked: a window that is not
  exactly one `windowFrom` makes, and a list of methods that is empty or holds an entry that names
  none (`namesMethod`, new in `./login`: `did`, or `did:<name>`).
- `checkIdToken(token, { did, head, audience, nonce })` checks an ID token against the verified head
  of the log it came with: `typ` `JWT`, `kid` `<DID>?versionId=<head>#key-1`, exactly one key for the
  login at the head, the signature, `iss` and `sub`, the audience, the nonce, `exp` exactly 300 s
  after `iat`. It reads no clock; `tokenWindowHolds` is the rule for the time, asked in the step that
  admits a login.
- One rule for a name and a picture that go with a login, on both sides (`login/given.ts`:
  `nameTaken`, `pictureTaken`, `givenOf`): the wallet gives only what it takes (`profileGiven`), a
  service reads only what it takes (`readProfileClaims`). A picture is now also checked at its
  content and its size, read from its header: a single still picture of the kind its data URI names
  (JPEG, WebP, and PNG, which is read here), every declared dimension within 1024 x 1024. Before,
  the wallet side looked at the form alone.
- `loginResponseHeaders(kind, origin, walletOrigins)` and `LOGIN_SERVICE_LIMITS`: who may read which
  answer of a service across origins, and the limits of its side of an exchange, for the service's
  HTTP part to set.
- `ID_TOKEN_TYP` and `TOKEN_LIFETIME_S` live in `login/profile.ts`.

## 0.33.0

Breaking: the experimental login identity per origin is removed.

- `KeyProvider.loginIdentity(origin)` (deviation D6), `loginOrigin` and `LOGIN_EXPERIMENTAL_PREFIX`
  are gone, with the row D6 of `DEVIATIONS.md`. The login at a service is the one on the holder
  (`holder.login`, 0.31.0 and 0.32.0): a signed request of a service that shows a DID, answered
  under an identifier of the person's own for that service (`KeyProvider.loginLogKey`, D8). No
  account made with the removed identity is carried over.

## 0.32.0

The confirmation of a login on the holder (experimental).

- `holder.login.confirm(request, give?)`: the gated act `login.confirm`. At the first confirmation
  at a service the person's identifier toward it is written (a did:vh log; the keys `update 0`,
  `update 1` and `auth 0` of `KeyProvider.loginLogKey`) and kept with the service, in the commit of
  the act; every later login signs under the identifier kept, and a service that changed its key
  moves on to the log that was verified. Then one POST to the checked `redirect_uri`: `id_token`,
  `state`, `did_log`.
- The ID token: `kid` `<DID>?versionId=<head>#key-1`, `iss` and `sub` the person's DID, `aud` the
  `client_id`, the request's `nonce`, `iat` the second of the act's time, `exp` 300 s later
  (`TOKEN_LIFETIME_S`). The answer stands under the window of the request and of the token: outside
  either at the decision nothing is written, outside either at the POST nothing is sent.
- Name and picture come from the own profile of the state the commit follows, never from the caller
  (`profileGiven`: the name; the picture only as `data:image/(webp|png|jpeg);base64,...` whose base64
  decodes, of at most 100 000 characters). The handle of an opened request shows them (`request.profile`), `give` turns
  each off (`{ name: false, picture: false }`), and a confirmation whose name or picture is no
  longer the one shown is refused with `profile-changed`: nothing is written or sent.
- `confirm` and `cancel` share the key of the attempt: another decision about a decided attempt,
  other switches for name and picture included, is `request-decided`.
- A key provider without `loginLogKey`: `keys-missing`. The engine hands `loginLogKey` to a
  preparation where the provider has it.
- The vector of the test bench (`test/login-log-vector.json`) comes out of the holder byte for byte:
  the person's log, the ID token, the body of the POST. A later login sends the same entries in the
  store's canonical form (the order of the members is the store's).
- `open` throws the engine's error where the store fails the commit that keeps a deactivated head.
- What the key provider answers is read once (the public key copied, `sign` applied to the object it
  came on), and the token is verified under the key the head of the identifier's log names before
  anything is written. did-log applies a signer's `sign` and a profile's `syntax` with
  `Reflect.apply`.
- A confirmation prepared at or past the request's end, or at a time a did:vh log cannot write (a
  year past 9999), is refused `outside-window`.

## 0.31.0

The login on the holder, without the confirmation (experimental): opening a request and declining it.

- `createHolder(ports, { login: { transport, now, appLink } })` gives the holder `login`; `now` must
  be one time base with the `when` of the other calls.
- `holder.login.open(link)`: the link, the service's log (fetched, verified, held against the head
  kept for a service the person logged into), the Request Object (status 200, served as
  `application/oauth-authz-req+jwt`, type and subtype without parameters). A frozen handle with
  `host`, `name` and `expiresAt`, or a refusal with its reason; nothing throws for what a link or a
  service says. It writes nothing but the deactivation of a service the person logged into, and
  sends nothing: a service that takes none of the wallet's DID methods gets no error response.
- `holder.login.cancel(request)`: the gated act `login.cancel`, one commit and then `user_cancelled`
  to the checked `redirect_uri`. A service the person logged into moves on to the log that was
  verified; for one never confirmed nothing is kept in `logins`.
- An attempt is the service's `state` under the SCID of its verified log, and its decision is kept
  in the act journal, in the commit of the act, under a key the app does not choose (a hash of the
  SCID and the `state`, so the journal does not name the service in the clear): decided
  once per store, over two handles, another signed form of the same attempt, a restart and a new
  scan. The same decision again answers `decided: 'before'` and sends nothing; `open` refuses a
  decided attempt with `request-decided`.
- The answer of a decision names apart: refused, decided (`now` or `before`), sent (`started`,
  `not-sent`, `unknown`), and the service's reply as `readReply` reads it. A commit of unknown
  outcome throws.
- A closed holder: `open` begins no fetch, reads no clock and hands out nothing, and answers
  `closed`, also where the holder was closed while `open` waited (for a fetch, a check, the state)
  and where what it waited for failed with the holder; a decision rejects `closed`.
- The login runs on the WebCrypto handle the holder resolved (`ports.crypto`), never on the
  platform's beside it. For that `verify`, `create`, `rotate`, `deactivate` (did-log), `keyHash`,
  `verifyService`, `checkRequestObject`, `jwsVerify` and `edVerify` take a `subtle`; without one they
  use the platform's, as before.
- `holder.logins()`: the services the person logged into.
- The ids of gated acts are the engine's: `Engine.gated(name, input, carry, key)` forms the actId
  under `GATED_PREFIX` (`gated:`), `act` refuses an id under it with `actid-reserved` (the id read
  once), and the journal entry of a gated act is marked. An entry an app's act left under such an id
  in a journal written earlier is told apart (`actid-foreign`): an attempt under it is
  `request-blocked`, not decided. The keeping of a deactivation does not depend on the ids the journal
  holds: its act runs under one that is free in the journal as read, and reads again where that id is
  taken meanwhile. (`gated` of 0.30 wrote under the bare key; no entry of the holder used it.)
- `Engine.crypto`: the handle the engine resolved and probed; the login and the group provenance use
  it instead of a second reading of the ports.
- A gated act that sends nothing can name a condition of time (`GatedApplied.holds`), asked at the
  decision at the holder's time and at the clock; `login.deactivated` keeps a deactivated head only
  at a time at which its log verifies.
- One rule from `open` to the POST for "this request may be acted on now": the window of its claims
  and `ServiceFacts.validFrom`, the time from which the service's verified log holds.
- `checkRequestObject`: `state` is 1 to `STATE_MAX` = 512 visible ASCII characters (RFC 6749 A.5).
- The login's ports are read once, before anything is awaited, and bound to the objects they came on.
- `ActError` gains `service-newer`, `service-moved`, `service-deactivated`, `service-unknown`,
  `actid-reserved`, `actid-foreign`.

## 0.30.0

The engine's gated act: a commit, then one POST, started by the engine itself. No holder entry uses
it yet (the acts of the login follow).

- `Engine.gated(name, input, carry, actId)` with `EngineOptions.gate` (`{ defs, transport, now }`): a
  human act on the engine's one commit path. The gate's clock is read at the call, after every
  preparation and right before the POST. `apply` decides at the holder's time, which is never before
  the clock read after the preparation.
- The window of the request an act answers has two ends and is the act's own function (`post.holds`).
  At the decision it must hold at the holder's time and at the clock as read: otherwise the act
  refuses with `outside-window` and commits nothing. Before the POST it must hold at the clock read
  then. A clock set back opens nothing.
- A conflict starts a new attempt of the same call. It reads and prepares anew and decides at a time
  that is not before any time an earlier attempt of the call decided at, whatever the clock does.
- A gated def's transition goes on to the commit path as the def returned it, not as a copy; of the
  gate's own it is read for `post` alone.
- The POST starts in the branch of the successful commit and nowhere else, before any listener, with
  nothing awaited between the clock, the window, the check that the engine is open (last) and the
  call of the transport's `post` (the method bound when the engine was built).
- Nothing is sent after a refusal, a conflict past the retry bound, a commit of unknown outcome, or
  `close()`. A repeat under the same `actId` answers from the journal, while the journal keeps the
  act, and sends nothing; whether the first call sent is then `unknown`.
- The result names apart what was committed, whether the transport's `post` was called (`started`
  with its answer, `not-sent` with the reason, `unknown`), and what it answered. `started` does not
  say that anything left the device: an error value of the transport's own checks means nothing did.
- A gated act is not a command, and no module reaches the start of a POST: `act` does not know the
  names, and the clock and the start are an argument `gated` alone passes to the commit path, not a
  member of any def or transition.
- A gated def's `prepare` and `apply`, the gate's clock and the transport's `post` are each read
  once when the engine is built, checked, and bound to the object they came on; a post's `holds` to
  the post. An object literal, a class instance with private members and a port that keeps its state
  beside its method all work.
- The gate's clock and the `when` of the app's other calls must be one time base: a gated act
  writes `lastWhen`.
- A closed engine answers `gated` with `closed` and asks nothing of the gate's clock: at the call, at
  the decision of an act that was running when it closed (nothing commits), and before the POST of
  one whose commit was under way (`not-sent`, `closed`).
- Once `close()` was called, no commit of the store that belongs to a gated call begins any more:
  not the act's own, at its first attempt or after a conflict, and not the give-up a repeat runs
  first for a document past its lifetime. All of them go through one place, which asks right before
  it calls the store, after everything prepared and checked before it (the `check` hook included).
  A commit already under way when the engine closes stands, and nothing is posted.
- The clock, a def's `apply` and a post's `holds` are functions of the caller: after each of them the
  engine is asked again whether it is open, before their answer is looked at. A closed engine
  answers `closed`, also where the def refused or the window did not hold.
- `GatedDef.apply` returns `GatedApplied | GatedRefusal`: a refusal without the latch, in the type;
  one that arrives all the same throws.
- `ActError` gains `outside-window`.

## 0.29.0

The login profile and the transport in `@real-life/trust-protocol/login` (experimental). Still no
flow: no holder act, no state across calls; the time is always an argument.

- `readLink(link, appLink)`: the outer link is exactly `appLink`, `#` and a fragment, read once as
  `application/x-www-form-urlencoded`, with exactly `client_id` and `request_uri`, each once and not
  empty. Any other parameter is refused (`request` with its own reason), and so is an empty one;
  `client_id` is `decentralized_identifier:` and a did:webvh that `locate` takes; `request_uri` is an
  https URL without credentials on exactly the DID's origin. An `appLink` with `#` or `?` is the
  caller's error (TypeError).
- `checkRequestObject(jwt, { clientId, service, nowS })`: a Request Object against a
  `VerifiedService`. The form and header rule of `jwsRead`, `typ` `oauth-authz-req+jwt`, `kid` the id
  of the one key in `ServiceFacts.keys`, which must be `<DID>#key-1` (`SERVICE_KEY_FRAGMENT`); a head
  with another key, or with a second entry in `authentication`, is refused: the entries are counted as
  written (`ServiceFacts.authenticationEntries`), also one a login cannot use, the signature (`jwsVerify`); `client_id` inside equal to the one
  outside and to the service's; `iss` text where present, `aud`, no `request`, `request_uri` or
  `response_uri`, `response_type`, `response_mode`, `scope`, `id_token_type`, `redirect_uri`, `nonce`,
  `state`, `client_metadata` (`client_name` at most `CLIENT_NAME_MAX` = 200 UTF-16 code units), the
  window, and `redirect_uri` on the service's origin. A `nowS` that is not a safe integer and a
  service this library instance did not issue are TypeErrors; nothing in `jwt` or `clientId` throws.
  The claims are the call's own, deeply frozen.
- `checkWindow(c, nowS)` and `windowHolds(w, nowMs)`: the one window rule: `exp` later than `iat` and at most
  `REQUEST_LIFETIME_S` = 300 s after it, half-open (`exp` excluded), `iat` and `nbf` at most `CLOCK_SKEW_S` = 60 s ahead. `subjectSupported(claims, method)`;
  `onOrigin(origin, uri)`. The constants `CLIENT_ID_PREFIX`, `SIOP_AUD`, `REQUEST_TYP`,
  `REQUEST_MEDIA_TYPE`, `ID_TOKEN_TYPE`, `DID_LOG_FIELD`, `REQUEST_LIFETIME_S`, `CLOCK_SKEW_S`,
  `CLIENT_NAME_MAX`; the type `RequestClaims`.
- `limitedTransport(send, { timeoutMs })`: https only, no credentials, no IP literal as host (judged on
  the host as the URL parser writes it), a redirect that `send` reports is not followed (a 3xx or `redirect: true`
  aborts), the body read as a stream and ended at the first chunk past the cap the caller names (what
  is measured is what is kept; empty chunks are bounded; the loop gives way to the timers every 256
  reads), a deadline at which the caller has its
  answer, an open stream is told to stop, and whatever `send` hands over afterwards is dropped unread. `fetchSend(fetch)`: the platform's `fetch` with `redirect: 'manual'`,
  `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`, `mode: 'cors'`; an
  opaque redirect is `redirect: true`; the body's reader is taken only when the body is read. `LOGIN_LIMITS`; the types `Fetched`, `Transport`, `Send`.
- `ServiceFacts.keys`: the keys of the `authentication` relation of the service's head (id and
  Multikey), frozen; none for a deactivated head. `ServiceFacts.authenticationEntries`: how many
  entries that relation has as written.

## 0.28.0

Codec 7: the holder's state gains the slice `logins` (experimental). No holder act fills it yet.

- `HolderState.logins.services`, keyed by the SCID of a service's DID log: the head of that log (the
  number of entries and the `versionId` of the last), `deactivated: true` once it is deactivated, and
  the person's identifier toward the service (its DID log as written and the counter of the key
  that holds). Schema `schemas/holder-state-v7.schema.json`, the generated `HolderStateV7`, the
  codec's validator 7.
- Migration 6 → 7 adds the empty slice; the fixtures of codec 6 are kept and read through it, those
  of codec 7 are `test/fixtures/state-v7*.json`, of which `state-v7.json` holds two services, one of
  them deactivated.
- The module `login/state` (not exported through an entry point) holds the rules of the slice:
  `relate` and `refusal` judge a verified service log against the head held, `goesOn` whether a new
  state of the slice may follow an old one, `violations` one state; `admit` and `advance` are the
  only two changes. The codec's validator 7 runs the rules of one state on every service it reads or
  writes, so a state that loads is one the two changes can continue. The invariants (`createHolder(..., { invariants: true })`) run `violations` as
  `login-state` and `goesOn` as `login-goes-on`.
- `ServiceFacts.versionIds`: the `versionId` of every entry of the verified service log, in order.

## 0.27.0

A new entry point, `@real-life/trust-protocol/login` (experimental), with three building blocks of
the wallet side of a login and no flow yet (no state, no holder act, no transport).

- The compact JWS, EdDSA with Ed25519 only: `jwsSignWith(header, payload, sign)` signs through a
  capability over raw bytes and sets `alg` itself (an `alg` that says otherwise, a `crit`, a header
  or payload that is not a JSON object is the caller's error); header, payload and `sign` are read
  once, before anything waits, and what it returns, `jwsRead` takes. `jwsRead(compact)` checks the
  form without the signature (three canonical base64url parts without padding, JSON objects with no
  member named twice, `alg` exactly `EdDSA`, no `crit`, a 64-byte signature, at most 256 KiB) and
  `jwsVerify(compact, publicKey)` the signature; `edVerify(publicKey, bytes, signature)` is the raw
  Ed25519 check. None of them throws for anything in the input.
- The verified service: `locate(did)` (did:webvh 1.0, The DID to HTTPS Transformation) and
  `verifyService(did, logText, now)`, which verifies a service's DID log as the log of that DID and
  only then issues a `VerifiedService`, an empty frozen object; `serviceOf(handle)` reads its facts
  (DID, SCID, origin, log URL, number of entries, head, deactivated) and throws a `TypeError` for
  anything this library instance did not issue; `isVerifiedService(x)`. A deactivated service gets a
  handle marked deactivated. `keyContext` is the HKDF info of the person's keys toward a service.
- `KeyProvider.loginLogKey(service, subjectMethod, role, index)` (optional), in `seedKeys`: a key of
  the person's login identifier, derived from a secret `HKDF-SHA-256(root, salt empty,
  "rltp/v1/x-login-log/")` under `keyContext`, only for a `VerifiedService` that is not deactivated;
  inputs are checked before anything waits (`TypeError`, `RangeError`). Every call returns its own
  frozen object with its own copy of the public key. Outside the label register of Identity §6.1:
  D8 in `DEVIATIONS.md`. The root export gains the type `VerifiedService` only.
- `jwsSignWith` writes `alg` as the header's first member whatever the other members are called
  (an integer-like name, a `toJSON` of the caller's). Byte inputs (`jwsVerify`, `edVerify`, a
  signer's answer, the public keys of did-log's writers) may be Uint8Arrays of another realm.
- `dist/json-names.*` is in the package's `files`; a test now checks that every module the entry
  points load is published.
- One rule for a JWS header, for reading and writing: `alg` exactly `EdDSA`, no `crit`, no `b64`
  (with or without `crit`), `kid` and `typ` strings where present. `jwsSignWith` refuses a result
  that would be longer than 256 KiB before the signer is asked.
- `verifyService` answers `unsupported` (a host that needs IDNA) only once the log holds otherwise.
  `locate` keeps `!`, `'`, `(`, `)`, `*` of a path segment percent-encoded.
- did-log: `fromJsonl` refuses a line that names a member twice in one object (JSON.parse keeps the
  last silently; the hashes and proofs are over the canonical form, whose names are unique). did-log
  reads the caller's input through helpers now shared with jws (`caller-input`), each module with
  its own register of refusals; nothing else of its behaviour changes.

## 0.26.0

A new entry point, `@real-life/trust-protocol/did-log` (experimental): the log of a login identifier
in the did:webvh 1.0 format, written and verified without witnesses, watchers or a web location.
Nothing in the root export or in the existing modules changes.

- `create`, `rotate`, `deactivate` write the log and sign each entry through a `Signer`
  (`{ publicKey, sign }`, raw Ed25519 over the hash data, `diSignWith`), never with a private key;
  the entries are byte for byte those `diSign` writes with the same key. The public key is copied
  when a call begins. The time of every entry is an input; the module reads no clock.
- What `create`, `rotate` and `deactivate` return, `verify` takes under the same profile, as the
  log of the same DID, with the time of the last written entry as the clock; otherwise they throw
  with verify's reason and return nothing (also for `unsupported`, and for `deactivate` under
  pre-rotation, never only the first of its two entries). `rotate` and `deactivate` take `profile`
  and verify the log they continue first; an empty or broken log ends in an `Error`. Every public
  key given to them must be 32 bytes.
- `verify` checks a whole log (parameters, pre-rotation, the proof, `versionId`, the SCID, the entry
  hash, `versionTime`, `state.id`) on a copy of its input and answers `ok`, `invalid` or
  `unsupported` (a version or a feature not built, once the rest of the entry verifies; an unknown
  version of `method` ends the check of its entry). Nothing in the log makes it throw; unusable
  options (`now` without a finite time, a negative or non-finite `toleranceSec`, a profile of the
  wrong form) throw an `Error`.
- An entry may nest at most 32 levels; a deeper one is `invalid`. The future limit is `now` plus the
  tolerance in whole milliseconds. Lists of the caller are read element by element; `sign` and a
  profile's `syntax` are called with the caller's object as `this`.
- Options, profile and signer are read once, when a call begins and before anything waits, into
  the call's own frozen values; a change the caller makes afterwards changes nothing. A profile's
  `did` must contain `{SCID}`; `method`, `parameters`, `family` and `syntax` are checked. A
  profile's `syntax` must be a pure function; `verify` asks it at most once per `id` and takes an
  answer that throws or is not `null` or `{ kind, reason }` as an invalid entry. A signer that fails
  (whatever it throws) ends a writer in an `Error` with the failure as its cause. `create` refuses
  `extraParameters`.
- Under pre-rotation `deactivate` writes its second entry exactly one second after `time`, the
  fraction kept.
- `loginKeys` is the one rule for which keys of a document a login can use; `create` and `rotate`
  check their result with it before signing and throw unless it yields at least one key, the
  expected ones (`rotate` without a new key on a document the login cannot use throws).
  `deactivate` does not ask for a login key.
- `toJsonl`, `fromJsonl` (strict: at most one final newline), `didOf`, `didDocument`, `multikey`,
  `rawOfMultikey`, `keyHash`.
- The method's name is a parameter (`Profile`); the profiles `vh` (did:vh, an editor's draft at
  DIF), `scidVh` (did:scid:vh:1 with the did:vh log format, an assumption) and `webvh(host)` with
  `webvhSyntax` ship with it. Not built: witnesses, watchers, `portable`.

## 0.25.0

The rest of trust-protocol#216 on the shared-connect holder, and the short messaging identity as an
option of the two acts.

- `SharedConnectView.relayed` (`boolean | null`): whether the link of the enactment names a relay
  (a service entry `parsePeer` reads as a relay). For the inviter its own link (`did`); for the
  responder the link it read (`link.from`), resolved when the link was read, so a did:peer:4 needs
  no asynchronous reading in the view. The responder's flow snapshot keeps the reading as
  `linkRelayed` (the flow snapshot is a free object in the codec: the stored state keeps its
  version). A responder's enactment stored without it states the value read from `link.from` when
  that is a did:peer:2, and `null` when it is a did:peer:4.
- `sharedconnect.back` after the inviter's acceptance: a new act is refused with `not-pending`
  while the enactment is open (before, it opened the contact from the card in the link although
  the code was no longer needed), and with `enactment-closed` once it is complete. The check runs
  in the preparation and in the apply, so an acceptance that commits while the act prepares
  refuses it as well; a back-code shown before the acceptance is not given out again by a new act.
  The act that gave a code, repeated under its `actId`, is answered from the journal with the
  same code, as every repeated human act is.
- The responder's completed enactment opens its relationship from the inviter's card in its issue
  step, or, where that issue carries no card, from the inviter's card in the link, verified when
  the link was read and for the pair the acceptance names. The inviter's rule is unchanged: a card
  from a back-code opens only at the acceptance and only for a link shown in person. Before, a
  responder that read the inviter's card in the link and got the acceptance before showing a
  back-code ended without a contact when the inviter's issue carried none, while the inviter had
  one. A relationship opened this way has no delivery hints for the counterpart: the link card
  carries none.
- `sharedconnect.show` and `sharedconnect.propose` take `assertion?: boolean`. With `false` this
  side's messaging identity is written without the `.A` segment (`peer2Of(ed, x, relays,
  { assertion: false })`, 50 characters shorter in the link). Without the input the identity is
  written as before, with `.A`; the vectors are unchanged.

## 0.24.0

The carrier context: a host builds the VTI mediator adapter, its delivery hint, the holder's
carrier proofs and the wire of one relationship at one carrier without the root (DEVIATION D7,
issue #219).

- `KeyProvider.carrierContext(N, C)` (optional on the port): the principal with its `sign` and the
  connection DID (`connection: {did, carrier}`) from one call, every part frozen, `N` not in it.
  `seedKeys` copies `N` once and derives both from that copy. A provider a host writes itself must
  keep the two from one relationship.
- `MediatorCarrierAdapter.open(context, wire, restored?, restoredAt?)`: takes both DIDs from the
  context and refuses a wire whose `connectionDid` (new, optional on `MediatorWire`) is not the
  context's. `deliveryHintOf(connection)` builds the hint from the same context.
  `holderContextOf(context, rkid, generation)` signs the carrier proofs through `sign`; the proofs
  are byte-identical.
- `./adapters/vti-mediator/software-keys` (new entry point): `connectionSeed(connection)` releases
  the 32-byte seed of one context's connection DID, for a wire over OpenVTC's packages, and only
  for a context of `seedKeys(seed, { exportConnectionSeed: true })`. `seedKeys` takes the WebCrypto
  handle or an options object as its second argument.
- `seedKeys(...).carrierPrincipal` returns a new frozen object on every call (before, every caller
  got the same cached object).
- Deprecated, removed in a later version (issue #219): `MediatorCarrierAdapter.create`,
  `deliveryHint`, `holderContext`, and `carrierPrincipal` / `carrierScopedIdentity` on the main
  entry point (they stay in `./internal`). Their behaviour is unchanged.
- The reference wire binding (`binding/vti-wire.mjs`) opens from the context's connection and
  refuses a root.
- `sharedConnectShow`: a code shown in person whose name does not fit the link budget beside the
  card now drops the name, not the card (before, the card went and an offline scan ended in
  `no-card`). The forms tried: card and name, card alone, name alone, neither. The enactment's
  `link.label` states the link as written (`null` when the name was dropped); an invalid name is
  refused with `link-invalid` as before.

## 0.23.0

`SharedConnectView` states three facts a host read from the holder's state or derived from other
members (trust-protocol#216):

- `nonce`: the nonce this side's messaging identity derives from, the argument a wire gives
  `KeyProvider.sharedConnectMessaging`. The inviter's handle (`id`) for the inviter; the
  responder's own challenge for the responder, which is not `id` (the inviter's handle) and not
  `carrierNonce`.
- `accepted`: the inviter's person accepted, or the inviter's acceptance arrived at the responder.
- `backShown`: the responder showed its proposal back as a code.

Nothing in the stored state changes. `test/exports.json` holds the runtime exports of every entry
point of `package.json`, with the members of exported namespace objects (types are not listed); a
change to them fails `test/exports.test.mjs` until the inventory moves with it.

## 0.22.0

shared-connect without a carrier: two codes leave both sides with a contact. A link shown in person
carries the inviter's card (the pair's X25519 key under the pair anchor), and the responder's back-code carries its card;
both in a reconstruction form under names a reader of another app passes over (`rel`, `t`, `ka`, `csig`). Two holder acts use them: `sharedConnectBack({ id })` (human) gives the back-code in
the event `sharedconnect.shown` and opens the responder's contact from the card in the link it
scanned; `sharedConnectReadBack(id, code, when)` takes the code on the inviter's side as a
delivered proposal, and the contact opens when the person accepts. Trust and an invitation into a
group are possible from then on; a message waits, as on every fresh tuple, for the first document
of the counterpart (`not-ready`). The acceptance, the credentials and the receipts follow by a
carrier and complete the enactment as before. `sharedConnectBack` is refused as `not-met` for a
link this side did not scan, as `no-card` for a link without a card (a sent link, a link of
0.20.0 or of another app), and as `code-too-long` when the back-code would pass 1200 characters
(`BACK_BUDGET`; the proposal's name is signed into the code): then no contact opens and the
enactment stays open.

The card in a link is signed over a digest of the link's `_from`, `_id` and `_exp` (`linkCardChallenge`), so it holds only under that messaging identity, handle and expiry; the card in a back-code is over the same digest of its `_from`, the proposal's id and the inviter's handle (`backCardChallenge`), so it holds for that one link. A code whose card does not verify is refused (`bad-card` for a link, no proposal from a back-code). An enactment that ended takes nothing from a back-code and shows none.
An acceptance that names another pair than the card in the link, and an issue whose card names
another key than the card in the code, are refused as `card`. An enactment that opened a contact
is kept whatever its end. `readBackCode` reads a back-code with its card; `proposeFromBackCode`
and a back-code without a card read as before. The card of a code carries no delivery hints: they come with the card of the issue step, so the
relationship is carried from the first documents a carrier brings. Links grow by about 225
characters; a link that would pass the budget of 990 goes without the card.

A document handed over again is recognised whatever order its members are written in (the step
machines compared the serialised text).

## 0.21.0

Experimental: `KeyProvider.loginIdentity(origin)` on `seedKeys`, the person's identity toward one web
origin they log into (a SIOPv2-shaped login, prototype in port-experimente `src/lab/anmeldung/`). One
`did:key` per origin (`scheme://host[:port]`, https or http), the same on every device with the same
root, different for every origin and every person; two web apps on different paths of the same origin
get the same identity. A signing callback over raw bytes, the key stays inside; every call returns its
own frozen object. Derived outside the label registry of Identity §6.1 under
`rltp/v1/x-login-experimental/` (deviation D6, issue #211). It is replaced at identity stage 3;
accounts a web app keeps for these identifiers are not migrated. New exports `loginOrigin`,
`LOGIN_EXPERIMENTAL_PREFIX`.

shared-connect: the proposal has no age gate of its own. The inviter refused a proposal older than
ten minutes (`not-fresh`), also on a link sent in a message that lives up to seven days: the person
who opened such a link was connected only if the inviter's device fetched the proposal within eleven
minutes. The link's `_exp` bounds the proposal now (`expired-link`); a code shown in person lives at
most ten minutes, so nothing changes there. A proposal dated in the future, and one past its own
`expiresAt`, are refused as before. The vector's must-fail case for the age gate fails as
`expired-link`; the definition's `freshness` text follows.

## 0.20.0

`GroupView.members[].contactId` also names a member whose contact proved who it is: the sealed pair
of the contact's group star, opened and checked against the group (5530–5580), now reaches the
roster. Before, only the two ends of an invitation knew each other there; two members that came in
through a third stayed unnamed to each other even after the proof was held. A member is named this way
only while the relationship that holds the proof belongs to one contact entry.

`pendingJoins()` on the holder: the invitations accepted and not yet answered by their inviters,
with the group's id and name and the inviting contact. No group stands for them in `groups()` until
the welcome arrives, so an app had nothing to show between the accept and the welcome.

## 0.19.0

`PromptView.groupName` for a `group-invite`: the group's name as the invitation states it, so an app
can show which group a person is invited into before they answer.

`groupProvenance(groupId)` on the holder: who invited whom, read from the invites the log's canonical
admissions enclose (Membership RLTP-MT-3400, RLTP-MT-8070); plural where two members admitted the
same person at once.

Access stage 1: the joining buffer lasts until the issuer's next answer. A page judges every
buffered entry as an arrival, after its own entries, and a buffered entry whose parent is still
missing is held for it with a repair, so the holder asks for that parent by name. Before, buffered
entries stayed unjudged until the own admission was accepted: a joining holder whose buffer held
its own admission, or an ancestor or a descendant the page did not bring, stayed joining until its
deadline unless a resume asked again. No member forwards an admission to its subject (`forwards`),
so holders that follow the exchange did not meet the first case.

## 0.18.0

`sharedConnectShow` takes `origin`: the link's host (the app's own, verified as an app link, with a
page for someone without the app); `_type` is then the absolute flow URI, and any reader of the
specification reads it.

shared-connect: the propose carries `threadId` equal to its `id`, as the opening document of the
exchange (SPEC §4.9); Keyring's inviter drops a propose without it. Vector regenerated.

shared-connect: a contact met when this side read or showed the code in one place and the
counterpart does not state `link` or `sent` (`metInEnactment`). Before, the counterpart had to
state `scan` or `displayed` too; a counterpart whose credential carries no `channel` (Keyring,
Consensual) left every contact "not met". The counterpart's statement is a self-report like our
own and adds no evidence; it stays a veto (an explicit link corrects the picture). Trust toward a
contact connected over a link is still refused (`not-met`).


shared-connect: `SharedConnectView.failure` names how the counterpart ended an enactment
(`status: 'failed'`): the code, the step and the message of its trust-task-error, as sent.
Until now the app saw only the event's code at the moment it came; a failure kept in the
enactment could not be read back.

## 0.17.0

shared-connect: the relationship the ceremony opens is carried. `sharedConnectShow`
and `sharedConnectPropose` take a carrier offer (`carrier: { nonce, deliveryHints }`),
the one `show` and `scan` take (Encounter 6080, 6090; Identity §7a.3), with the same
checks (`card-invalid`, `carrier-nonce-invalid`). The nonce enters the register at
the act, under the relationship the pair label opens; the hints travel under the
pair anchor's signature in this side's card of the issue step
(`ext["org.real-life.rltp"].card.deliveryHints`; `Party.deliveryHints`,
`FlowOptions.deliveryHints`, kept in the flow snapshot across a restart). The
contact view of such a relationship shows `carrierNonce` and the counterpart's
`counterpartDeliveryHints` from its card, so a carrier adapter runs for it as for a
relationship of encounter-scan. Without an offer nothing changes: no nonce, no
hints, the relationship is not carried. `SharedConnectView.carrierNonce` names the
nonce of an enactment, also one that ended without a relationship (the nonce stays
in the register; the app takes its carrier down). The act's input types are exported
(`SharedConnectShowInput`, `SharedConnectProposeInput`). No codec change (the snapshot is opaque
to the codec).

## 0.16.0

shared-connect on the holder, 9 November 2026: the flow machines (`sharedConnectFlow`),
the holder module with its acts, prompt and view, the contact book's origin and class,
and trust only toward an entry that met. Codec 6 (migration from 5: an empty
`sharedConnect.enactments`). 0.15.0 was prepared (the flow machines alone) and not
published; this release carries it.

shared-connect: the credential carries the two registry contexts only and no
vendor type, and cites its enactment with the DTG spec's own members:
`taskContext` (the propose's id) and `taskDigestMultibase` (the propose's task
digest, base58btc; `taskDigest()`), compared over bytes (`vrc-citation`). The
one member DTG has no term for, `channel`, is the IRI
`https://real-life.org/rltp/v1#channel` in `credentialSubject` (`CHANNEL_IRI`,
`channelOf()`, `vrc-channel`); proposed to the DTG registry context. `binding`
stays as the Encounter construction but the credential no longer carries it
(`credential(me, subjectPair, proposeDoc, channel, now)`, `IssueExpectation.propose`).
Keyring's store refused a credential with a third context (8 November, run 3);
with this form the run completed on both sides without accommodation. Vector
regenerated. Probes for a counterpart: `statedDigest`, `digestBase`,
`credentialProfile` (`--no-stated-digest`, `--digest-base58`, `--plain-vrc`).

shared-connect on the holder (new module `shared-connect-holder.ts`, registered
in `createHolder`; codec 6 slice `sharedConnect.enactments`): the acts
`sharedconnect.show` (the inviter: fresh pair label, fresh 16-byte handle, the
link), `sharedconnect.propose` (the responder: reads a link, proposes, sends)
and `sharedconnect.receive` (a document the carrier delivered, with its TSP
sender); the propose opens a prompt of kind `shared-connect-confirm`, decided
through `decide(promptId, 'accept' | 'decline')`; the view `sharedConnect()`;
events `sharedconnect.shown` / `proposed` / `send` / `pending` / `accepted` /
`declined` / `credential` / `complete` / `failed` / `refused`; refusals
`link-invalid`, `enactment-unknown`, `enactment-closed`, `not-pending`,
`concurrent`, `keys-missing`. The pair identifier of an enactment is a register
label (anchor and X25519 key from the KeyProvider, as encounter-scan); the
messaging identity is the per-encounter did:peer:2 from the new optional
`KeyProvider.sharedConnectMessaging(nonce)` (`seedKeys` has it; D5 narrowed to
it). The issue step carries this side's X25519 key as a card signed under the
pair anchor in `ext["org.real-life.rltp"].card` (`issueCard`, `cardOfIssue`,
`checkIssue` verifies it, refusal `card`; `FlowOptions.card`); when both cards
came, completion opens a contact and relationship through the continuity tuple
(a WoT-to-WoT enactment), otherwise the credential is held without an RLTP
channel. A complete enactment stays: its snapshot is where the holder keeps both
signed credentials and the cited propose (the relationship stores identifiers and
keys, no credentials). A declined or failed enactment leaves 30 days after it
closed (`closedAt`), a never answered one 30 days after its link expired; the
counterpart's error while the confirmation is open closes the prompt. Signers of the steps and the credential may be callbacks
(`StepSigner`, `PairSigner`), so a module signs through the KeyProvider; the
flow machines copy a restored snapshot instead of mutating it.

shared-connect contacts in the contact book (plan A2/A3): `ContactView.sharedConnect`
names the enactment that opened the contact, this side's channel, the counterpart's
channel as its credential states it, and whether the entry met. An entry met when any of
its tuples came from an encounter, an introduction, or an enactment in which both sides
state a code read in one place (`scan` / `displayed`); one side's statement is not a
meeting, a link (`link` / `sent`) on either side is not, and the two statements are what
the participants said, not proof of co-presence. `SharedConnectView.theirChannel` and
`.met` say the same for every enactment, so a contact without an RLTP channel (a
counterpart without a card: Keyring, Consensual) shows its class from there. Trust goes
only to an entry that met: `trust.set` and `trust.setClass anchorMapping on` refuse
`not-met`. One derivation for the view and the check, by the pair labels of the entry's
tuples, so it follows a merge, a split, a rename and a chaining by continuity, and a later
link never devalues an earlier meeting. Exported: `SharedConnectOrigin`,
`SharedConnectChannel`, `metByChannel`, `metInEnactment`. No new state: under design (d) a
WoT-to-WoT enactment opens the ordinary contact and relationship through the continuity
tuple, and a foreign counterpart's credentials stay in the enactment.

## 0.14.0

shared-connect after the first live run with Keyring and the reviews of
8 November 2026 (did:peer:4, did:peer:0, libp2p relays, condensed peer
DIDs, three steps, digests over bytes, the acceptance without a window;
the ceremony definition under `interop/ceremonies/`), and the group log's
held entries, repair continuation, content key and standing (#162, #163,
#164). **Breaking** for shared-connect against 0.13.0: `sharedConnectLink`,
`readSharedConnectLink` and `proposeFromBackCode` are asynchronous; `Step`
has no `accept`.

- Held entries (#162): the group sum is checked after the own partition
  made room, so a full partition elsewhere never refuses an entry that
  fits; a held entry no parent and no proof healed leaves after
  `HELD_LIFETIME` (P90D), at intake and at tick, its repair with it.
- Repair (#163): the continuation of a repair's answer asks for what is
  still missing by name (`stillWanted`), not by cursor. Rule 0 carries the
  group bound: an admission into a group of `GROUP_BOUND` (4096) members
  is not canonical (RLTP-ACC-5410).

shared-connect: the acceptance (`propose#response`) has no freshness window
any more (`checkAccept`); like the issue steps it answers in the thread of a
document this side holds, so a late one is evidence, not a command, and the
offline path or a late inbox fetch completes. `issuedAt` in the future and
`expiresAt` are still refused. The definition's `freshness` text follows.

shared-connect: `vrcDigestMultibase` and the credential's `enactmentBinding`
are compared with core's `sameDigest`, over the decoded multihash bytes in
canonical spelling (Trust Tasks §4.9.3 / §6.6), as Encounter, Membership and
Access already do. A counterpart that encodes its digest in base58btc
(Keyring) names the same credential as ours in base64url; a non-canonical or
undecodable digest is refused as `vrc-digest`, never thrown. `toU` refuses an
encoded length other than 47 or 48 characters before decoding (#177). Found
reading Keyring's receipt code before the second live run.

shared-connect, after the first live run with Keyring (7 November 2026)
and the Trust Stackers' code read: both peer DID forms, the pairwise
identifier as Keyring writes it, a libp2p relay endpoint, the condensed
DID, and the ceremony's three steps.

- **did:peer:4** beside did:peer:2 as the messaging identity: `peer4Of`,
  `parsePeer4` (long form; the hash binds the document; a short form
  resolves only against a long form held in `known`), `parsePeer`,
  `peer4Short`, `canonicalVid` / `sameVid` (one identity, two spellings).
  The link and a propose carry the long form; later steps may use the
  short form. Checked against the example of the DIF Peer DID spec.
  **Breaking:** `sharedConnectLink`, `readSharedConnectLink` and
  `proposeFromBackCode` are asynchronous now (the did:peer:4 hash is a
  WebCrypto digest). Measured live: the VTI mediator (Affinidi 0.45) does
  not resolve did:peer:4 in its authcrypt login, so a side that logs in
  there uses did:peer:2.
- **`relationshipDid` as `did:peer:0`** (`pairKeyOf`, `verifyPairCredential`):
  the same Ed25519 key as a did:key under another method name, which
  Keyring writes. Found in the first live run.
- **A libp2p relay** (`tsp-libp2p`): a `TSPTransport` service whose endpoint
  is `{peerId, multiaddrs}` (Trust Stackers) is read as a relay with its
  multiaddrs; `Relay.multiaddrs` (new, optional).
- **Peer DIDs without the assertionMethod segment**: `peer2Of`, `peer4Of`
  and `partyFromSeeds` take `{ assertion: false }` (`.V<ed>.E<x>`, 50
  characters shorter); the step proofs need only `authentication`.
- **Three steps** (breaking): a step is a request with its response
  (Trust Tasks §4.11.2), as Keyring names them. The acceptance carries
  `ceremony.step` `propose`; `Step` no longer has `accept`; `checkAccept`
  refuses an acceptance under any other step. Vector regenerated.
- A `did:peer:4` as the Trust Stackers write it resolves: post-quantum keys
  beside the Ed25519 and X25519 keys, a second authentication key, a JWK
  method; the parser picks the first Ed25519 key under `authentication`
  and the first X25519 key under `keyAgreement` and leaves the rest alone.
  A method id in the long form verifies as well as one in the short form.
  A correctly hashed document of the wrong shape is refused, never thrown
  (#170). A `did:peer:0` credential proof must name the key's one absolute
  id. Refusal `issuer-not-peer` (was `issuer-not-peer2`).
- `checkPropose` takes the link's `exp`; `checkReceipt` (new); envelope and
  payload shape checked before any signature work; `issuedAt` not in the
  future; the expiry tolerance works in the document's favour.

- **`KeyProvider.contentKey(group)`** (new, #164): the epoch-0 content key
  a founding commits to (Access 9710) is the provider's derivation for the
  group DID under `rltp/v1/x-content-key-stage1/`, never stored; the key
  port derives it again. `Group.contentKey` is gone (codec 5, which no
  released library wrote); entropy purpose `content.key` is gone.
  `seedKeys` provides it; a provider without it founds no group.
- **Retention after left or void** (#164): `Group.endedAt` (new) marks
  when the standing ended; a horizon (P90D) later tick lets the log and the
  roster go and keeps the entry with its name and phase.

The holder's standing in a group is decided in one place. `advance`
(membership/replica.ts) first takes every effect on the log (the intake,
the joining buffer released, held entries healed), then `standingOf`
decides member, joining, void or left from the materialization after all
of it, and the group, its events and its documents follow from that
standing alone. `standingProblem` states what a stored standing must
satisfy against the materialization; every step checks it before it
commits, and the commit invariants check its synchronous part. No wire
change, no codec change.

- `leaveGroup` takes the standing the step reached; a leave that did not
  take effect is `not-yet-canonical`.
- Test: the same signed operations delivered in every order, one by one,
  as one page, as two pages, doubled, and out of order with a repair in
  between give the same members, the same memberOp and a standing that
  matches the materialization.

## 0.13.0

Groups have an authority log (Access 0.58, stage 1 of the group log).
Until now a holder knew the members it admitted and the roster its welcome
carried; a member admitted later was unknown to earlier members. Now the
group's state is a set of signed operations every member holds, and the
membership is a pure function of that set. Members exchange the set along
the invitation edges; no CRDT and no service.

- **`access` module** (new): the envelope `rltp-access/0.25` with its
  self-addressing id (3100), the genesis under `linear/0.1` (3.4.1: the
  group key and the founder sign, the epoch-0 content key committed and
  kept by the founder, undistributed), `member.add` under rules 0–5 (5.3),
  `member.leave`; the materialization (3335); the admission of entries
  (Replication 7.1: form first, held entries for a missing parent or an
  incomplete proof, healing ancestor-first, bounds per sender and group).
  The exchange (`access/exchange`): `x-access-entry/0.1` (one entry),
  `x-access-sync/0.1` (a request: `have`, `want`, `cursor`) and
  `x-access-page/0.1` (the answer, ancestor-first, page by page); the
  repair of a missing parent at its sender; forwarding along the
  invitation edges, never an admission to its own subject.
- **Founding** (breaking): `foundGroup` writes the genesis above; the
  earlier `group-genesis@probe` is gone. The group's name is no longer in
  the genesis: it is local and travels in the welcome.
- **Admission and join** (breaking): the admitting member authors the
  `member.add` and forwards it to the members it knows by invitation. The
  welcome carries no operation ids (Access 3005); the new member validates
  the genesis against the digest its invite pinned (3070, 3085), is
  `joining`, fetches the log from the welcome's issuer, and is a member
  once the log confirms its admission (`group.joined`). A join the log
  does not confirm becomes `void`. Only a member invites, admits, answers
  and stands in the group star.
- **`leaveGroup(groupId, opts)`** (new, human, `membership.leave`): the
  own `member.leave`, effective at once (DEVIATION D2); a leave as the
  sole member dissolves the group (4410). **`syncGroups({when, groupId?})`**
  (new, `membership.sync`): requests to every invitation edge, or to the
  issuer while joining; the app calls it when it comes back online.
- **Events** (new): `group.joining`, `group.void`, `group.left`,
  `group.departed`; `group.admitted` also for members the log shows.
  **`GroupView.phase`** (new): `joining`, `member`, `void`, `left`.
- **`KeyProvider.serviceIdentity(group)`** (new): the founder's service
  identity in the genesis, derived per person and group under
  `rltp/v1/x-service-identity-stage1/` (DEVIATION D3). `seedKeys` provides
  it. A custom provider without it still starts; a founding then fails
  with `InfraError('key-provider')` naming it.
- **Codec 5** (breaking for stored states): a group carries `phase`, `log`
  (with the local mark `x-rltp-access-stage: 1`), `syncs`, `issuer`,
  `contentKey`, `joinUntil`; `genesis` is gone. Codec 4 is read through a
  migration: a group of the earlier form stands as a member's group
  without a log (shown, no invitation, no exchange). Entropy purpose
  `content.key` (new); refusal codes `not-yet-canonical`, `oversize` (new).
- **`DEVIATIONS.md`** (new): every reading of a specification against its
  text, with its issue (trust-protocol #154–#157); CI fails once an issue
  closes while its row stands.

What stage 1 is against the Replication Contract: an exchange under the
unattested exchange profile (§4.4), class `replica`, with the pair
channel and its binding to a member anchor in place of §6; no registered
adapter, none of the guarantees I1–I16, an entry bound below the floor of
§9. Not built: key distribution and transitions, the conflict matrix,
`policy.change`, device cards, views, `member.remove`, the pending exit.

The shared connection ceremony across apps, as agreed with Consensual and
Keyring (trustoverip/dtgwg-trust-tasks-tf#1034 as revised on 5 November
2026, dtgwg-vti-spec#86): two registry Trust Tasks, one ceremony
definition, a VTI trigger link whose `_from` is a per-encounter
`did:peer:2` carrying the inviter's relays. Draft; the registry entries are
proposed, not registered. No change to the encounter ceremony.

- **`sharedConnect`** (new module, exported as a namespace): `peer2Of` /
  `parsePeer2` / `peer2MethodFor` (did:peer:2 numalgo 2 by the DIF rules,
  verification relationships as the purpose codes say, keys numbered in
  order of appearance, local resolution, both TSP service spellings read;
  our producers write `.V<ed>.A<ed>.E<x>`), `sharedConnectLink` /
  `readSharedConnectLink` / `normalLabel` (the trigger link with `_from`,
  `_id`, `_exp`, `_type` and the proposed `_label`; checks in the order of
  VTI-LNK-020, the flow compared as a whole URI, expiry caps of 10 minutes
  for codes and 7 days for links), `propose` / `accept` / `credential` /
  `issue` / `receipt` (the five documents and the receipts; `EncounterCredential`
  only for `scan` or `displayed`, a plain `RelationshipCredential` over a link; step proofs
  under `authentication` by the issuer's authentication key; the response
  payload is closed, the inviter's name travels in `_label`),
  `checkPropose` / `checkAccept` / `checkIssue` / `checkReceipt` (what each
  receiving side refuses, envelope and payload shape first, the link's
  `_exp` bounding the handle), `binding` (RLTP-ENC-5330 under the ceremony
  URI), `backCodeOf` / `proposeFromBackCode` (the offline path: the propose
  in reconstruction form), `partyFromSeeds`.
- `vectors/shared-connect.json` (new, with `mustFail` cases) and a third row
  in `vectors/shared-connect-binding.json` for the `shared-connect/0.1`
  ceremony URI.
- Known gaps of this casting: `_from` and `issuer` must be a `did:peer:2`
  (the long form of `did:peer:4`, which the registry entry admits, is
  refused as `unsupported-vid`); `relationshipDid` must be an Ed25519
  `did:key` (`unsupported-pair-did` otherwise); the library keeps no replay
  state for a propose seen twice.

## 0.12.0

The contact view names the contacts shared with a contact. The holder
already matched every accepted star against the anchors it holds (6160,
6390) and kept the matches in its state; nothing handed them out. No wire
change.

- **`ContactView.sharedContacts`** (new): the entry ids of the holder's
  other contacts the contact's last completed star hit, over its heads,
  sorted; the contact's claim (5.2, no veracity). Undefined while no star
  was ever accepted on a head, the empty list when one was and hit nothing,
  the same shape as `sharedGroups`.

A challenge is exactly 16 bytes, written as canonical unpadded base64url
(Encounter §5.3): 22 characters, the four unused bits of the last one
zero. The same value is then also a VTI trigger-link handle (VTI-LNK-033).
No wire change: the schemas accept 22 to 88 characters as before, and a
held challenge of the earlier 132-bit form is still resolved and answered.

- **`challengeOf(bytes)`** (breaking): takes exactly 16 bytes, was 17
  (cut to 22 characters). A caller that passes 17 bytes now gets an
  error; pass 16.
- The holder draws 16 bytes of `challenge` entropy, was 17.

## 0.11.0

The holder founds its personal community (Identity §2, §5.4, §9.3). Until
now nothing in the library set the community anchor: the tests built it
into the state, and a holder created through the API could not give trust
(`no-community`). No wire change; a minor, because the holder has a new act.

- **`foundPersonalCommunity({name}, opts)`** (new, human,
  `membership.foundPersonal`): an ordinary group founded under a fresh
  pair anchor (Access 3.4.1, the same founding as `foundGroup`), whose
  genesis digest D names the community anchor `group/<D>` at generation 1.
  The label is registered with the founding; `register.community` takes
  D at head `1`, which the Trust act (2770), the anchor mapping and the
  rotation build on. The group is the holder's own: unlisted, so it stands
  in no group star (nobody can match a group of one), out of `groups`, and
  `invite` into it is refused (`personal-community`). A second founding is
  refused (`already-founded`); the act replays under its actId like every
  human act. Event `group.founded`.
- **`ActError`** gains `already-founded` and `personal-community`.
- **`groups`** (view) leaves the personal community out.
- **`profile`** (view) carries `community` (the genesis digest and the head
  generation) once the community is founded, so a host knows whether to
  found it.

## 0.10.2

Takes up the Delivery Contract 0.85.2 (Open Issue DO-10): a proof is
read under the purpose `authentication` beside `assertionMethod`. The
Trust Tasks framework asks a producer to sign a Trust Task document for
`authentication` (TT §4.7.3, Working Draft 0.7.0), and a `did:key`'s one
signing key holds both relationships. Readers take both before any
writer switches, so the library still signs for `assertionMethod`. No
wire change of this side, so a patch.

- **`diVerify`** accepts `proofPurpose` `assertionMethod` and
  `authentication`; `capabilityInvocation`, `capabilityDelegation`,
  `keyAgreement`, any other value and an absent purpose stay false.
  Every other gate is unchanged. For an RLTP document the schema check
  still refuses `authentication` first: the delivery document schema
  pins `assertionMethod` until a later Delivery casting, and the
  credentials stay `assertionMethod` as attestations (DO-10).
- **`PROOF_PURPOSES_READ`** (new): the purposes `diVerify` reads.
- **Vectors.** `proof-purpose.json` (new): the Trust Tasks TF baseline
  document signed under each purpose, the `assertionMethod` case the
  TF's proofValue byte for byte. `vectors/tf-proof/` (new): the TF's
  shared proof vectors with the RLTP reading of each, checked by
  `conformance/tf-proof-vectors.mjs`; the timestamp-spellings vector,
  signed for `authentication`, now verifies.

## 0.10.1

Takes up the VTI Mediator Adapter Profile 0.30 and the Delivery Contract
0.85.1: a counterpart's refusal is read in `trust-task-error/0.6` and
the earlier `0.2` to `0.4` as in 0.5. The registry's libraries write 0.6 since the registry
published it (`extends: "0.5"`, the standard codes
`unsupportedExtension` and `indeterminate`); 0.10.0 read only 0.5, so a
0.6 refusal was logged and acknowledged and the document stayed open
until the horizon. No wire change of this side, so a patch.

- **`readTrustTaskError`** and `readBindingEnvelope` read
  `trust-task-error/0.2` to `0.6` (RLTP-VTI-5015), each with the
  standard codes and members of its registry schema: `cancelled` before
  0.5, `idConflict` before 0.4, `inResponseTo` in 0.2 (which binds by
  `threadId`), `unsupportedExtension` or `indeterminate` before 0.6 make
  a document no refusal. 0.1 (snake-case codes) and 0.7 and later are
  not read.
- **`TRUST_TASK_ERROR_TYPES`** (new): the Type URIs read, oldest first.
  `TRUST_TASK_ERROR_TYPE` stays the 0.5 URI.
- **Codes** (RLTP-VTI-5020). `unsupportedExtension` is a terminal
  verdict and joins `ReceiverRefusalCode`. `indeterminate` is never a
  refusal: `readTrustTaskError` reads it as the new verdict `undecided`
  (`retryable`, `retryAfter`); the adapter moves no submission on it,
  with `retryable: true` bounds the next attempt, with `false` makes no
  further attempt in this opening, and carries a bound one in the
  collection beside the unchanged report with the new optional
  `CollectedAnswer.diagnosis` (`{ code: 'indeterminate', retryable }`),
  acknowledged at the conclusion.
- **Hosts.** `ReceiverRefusalCode` and `TrustTaskErrorReading` gain a
  member each: an exhaustive `switch` over either needs a case.
- **Storage.** The stored state accepts the code `unsupportedExtension`
  on a refused outbox step (codec 4, an added enum value; the codec
  stays 4). A state holding this code is not read by 0.10.0, which
  refuses it as `shape`, not as `codec-newer`: once a counterpart has
  sent `unsupportedExtension` with `retryable: false`, a host cannot go
  back to 0.10.0 with that state.
- **Vectors.** `vti-sealed-envelope.json` carries 0.6 answers as
  trust-tasks-rs 0.36.0 sends them (`unsupportedType`, `indeterminate`
  retryable and not, each with its `diagnosis`, `unsupportedExtension`),
  answers in 0.4, 0.3 and 0.2 (by `threadId`), and as no answer a 0.5
  document with 0.6 codes, `cancelled` in 0.4, `idConflict` in 0.3,
  `inResponseTo` in 0.2, and the versions 0.1 and 0.7; `types.errors` replaces
  `types.error`.

## 0.10.0

Takes up the Delivery Contract 0.85, the VTI Mediator Adapter Profile
0.29 and Identity 0.55: every document travels as a Trust Task document
in the registry's TSP binding, one wire identity per relationship and
carrier, and `accepted` carries `held`. A wire break, so a minor version:
a 0.9 adapter reads the carried document as no envelope, a 0.10 adapter
refuses a bare seal as payload, and nothing accepts both forms. It also
takes up Encounter 0.32 (RLTP-ENC-2150, 2155): a reader accepts a
timestamp in the offset spelling `+00:00` beside `Z`.

- **`calOK`** accepts `Z` and `+00:00`, at most three fractional digits
  and at most 29 characters, and still rejects `-00:00`, every other
  offset, a lowercase `t` or `z` and a calendar-invalid date. Every
  reader of the library goes through it: cards, credentials, delivery
  documents, acknowledgements, membership documents, proofs.
- **Schemas.** The timestamp pattern of the Encounter 2.3 schemas
  (contact card, encounter credential, delivery document, access vouch,
  membership invite and prelude request) takes `(Z|\+00:00)$` with
  `maxLength` 29; `schemas.ts` and `wire.ts` regenerated. The Trust
  Layer and Message Tasks schemas keep their own `Z` rules
  (RLTP-TRU-2530, RLTP-MSG-3030).
- **Unchanged.** `iso` writes `Z`; digests and proofs run over the
  received bytes, so a document in the offset spelling has its own
  digest; `tsec` reads both spellings as the same instant.

- **The carried document** (`./adapters/vti-mediator`). Every deposit's
  payload is the JCS of the binding envelope
  `{ type: 'https://trusttasks.org/binding/tsp/0.1/envelope', document }`
  around a `sealed-envelope/0.1` document whose payload is the seal,
  `issuer` this side's and `recipient` the counterpart's connection DID,
  `id` = `threadId` a UUID v8 of SHA-256(`rltp/v1/sealed-envelope-id` ‖
  JCS({issuer, recipient, seal})), `issuedAt` the entry's `since` in whole
  seconds, no proof. New: `wrapSealed`, `sealedEnvelopeId`,
  `readBindingEnvelope`, `readTrustTaskNextStep`,
  `TSP_BINDING_ENVELOPE_TYPE`, `TRUST_TASK_NEXT_STEP_TYPE`,
  `SEALED_ENVELOPE_TYPE` (also from `task-uri`),
  `SEALED_ENVELOPE_DOCUMENT_BOUND` (90 112), `DECLARED.payloadBound`
  (90 182), `BindingReading`.
- **Receipt** (RLTP-VTI-7160). The adapter reads every payload with its
  authenticated sender: a carried document from the sender to this side
  (profile, `threadId` = `id`, canonical ciphertext) becomes an item whose
  bytes are the JCS of the seal, its queue id the digest of the payload;
  everything else is logged through `wire.log` and acknowledged at the
  adapter's next step, never an item.
- **Answers** (RLTP-VTI-5040 to 5060). A counterpart's
  `trust-task-error/0.5` or `trust-task-next-step/0.1` binds the
  submission whose carried document's `id` it names (`inResponseTo.id`,
  else `threadId`), its parties checked against the sender and this side,
  its timestamps any RFC 3339 date-time (nine fractional digits, offsets).
  The adapter applies it: a terminal refusal fails the submission
  (`rejected-by-receiver`), a retryable one bounds its next attempt,
  `idConflict` answers it, a next step (its proof, if any, verified under
  the issuer) makes it `accepted` with `held: true`, which the give-up
  horizon does not end. `SubmissionState` and `deliveryReportOf` carry
  `held`; `TriasReport` `accepted` has `held?: true`. An error document
  with a `proof` is held to it like a next step; an answer to a carried
  acknowledgement changes nothing.
- **Answers across openings** (RLTP-VTI-5065, Delivery RLTP-DEL-6150).
  `pendingTransport(when)` answers `answerable` beside `entries`: the
  accepted documents not yet terminal, `held` marked, with envelope,
  recipient and first submission (`AnswerableEntry`), derived from the
  outbox (the codec is unchanged), refused by `mayHandOver`. `reconcile`
  files them as submissions without an attempt in their state, computes
  their carried document's `id`, and binds a counterpart's answer to
  them; the adapter's horizon does not end them, a later view without
  them withdraws nothing.
- **The answer contract** (RLTP-VTI-5065, 5070, 5080). Every filed
  submission, custody or offered, gets its carried document's `id` when
  it is filed, independent of any attempt; answers wait, unacknowledged,
  until the opening's first `reconcile` (or `submit`) and every id is
  known, then take one path (bind and apply). Only the recipient the
  document named may change it (the sender checked at the transition,
  whatever the wire lets through). A bound answer travels in the
  collection, `Collection.answers: CollectedAnswer[]` (`{ queueId,
  submissionId, report }`): the host records the report at the holder,
  then concludes; the answer is acknowledged only at that conclusion, so
  a crash at any point re-delivers and re-binds it, and the holder's
  report is idempotent. Answers also wait while the wire names no
  counterpart; waiting and bound answers count toward the queue floor by
  number and by bytes (64, 1 MiB).
- **One wire identity.** The connection DID sends and collects;
  `carrierScopedIdentity` has no `egress` scope, `EGRESS_INFO_PREFIX` and
  the adapter's `egressDid` are gone. `deliveryHint` builds the
  three-member hint; `readDeliveryHint(s)` reads three members, or a
  fourth `rltpEgress` ignored, and `DeliveryHintIdentities` is
  `{ connectionDid, carrier }`; `readDeliveryHints(hints, C, {connection})`.
  `depositAddressing(mode, self, peer, C)` takes the connection DID.
- **Mode `direct`** replaces `egress-session` (`SendMode`): the inner
  message alone on the connection DID's session. A restored send state
  with mode `egress-session` (0.9) is read as `direct`; golden fixtures
  `test/adapter-fixtures/ack-state-direct-refused*.json`.
- **`MediatorWire`** (breaking): `deposit(accessToken, bytes, mode)` (no
  egress parameter; `bytes` the binding envelope),
  `onDeliver(cb(bytes, sender))`, `counterpart(): string | null`
  (required), `log?(line)`. `submit()` takes the JCS bytes of a sealed
  envelope and refuses anything else with a `TypeError`.
- **Holder.** `accepted` carries the closed feature `held` (Delivery
  RLTP-DEL-6140). A report `{ status: 'accepted', held: true }` makes a
  document that is not yet terminal accepted and held, once, and
  announces it as `delivery.status` with `held: true`. A held document is
  ended neither by the holder's horizon nor by its sender lifetime
  (RLTP-DEL-6110); only a valid acknowledgement (`delivered`) or a
  `rejected-by-receiver` report (`failed`) ends it. `heldOf(item)`;
  `DeliveryItemView.held`.
- **Codec 4**: codec 3 plus the optional `held` on an accepted outbox
  step and on its `delivery.status` event. A codec-3 state is read
  through `MIGRATIONS[3]`, which sets only the version, so the state of
  0.9.1 loads unchanged. New: `schemas/holder-state-v4.schema.json`,
  `HolderStateV4`, fixtures `state-v4*.json` from
  `test/fixtures/gen-state-v4.mjs`; the codec-3 fixtures are kept as
  written.

## 0.9.1

Takes up the VTI Mediator Adapter Profile 0.28 (RLTP-VTI-3120): a refusal
of direct delivery is a state of the relationship at the carrier, not of
one opening.

- **`MediatorWire.directRefused?(): boolean`** (optional). A wire says
  with it, from the moment the carrier's report arrives, that the carrier
  refused direct delivery on the egress session; the report comes after
  the refused deposit was accepted. The adapter reads it at `advance()`,
  before every hand-over and in `ackState()`. A wire without it can
  still report the refusal as `WireError('direct-refused')` on a later
  deposit in mode `egress-session`.
- **The record.** The adapter records the instant in the send state
  (`SendState.directRefusedAt`) and from then on hands nothing over and
  deposits nothing for the relationship: every submission reads
  `awaiting-transport(carrier-refused-retriable)` and fails at its
  give-up horizon (`expired-by-adapter-policy`). A successor restored from `ackState()` keeps it. Any
  other `refused-retriable` records nothing.
- **Storage.** `SendState` gains the optional `directRefusedAt`; a
  missing field is "not refused". The restore check stays fail-closed: the
  field only in `egress-session`, a finite instant not after `restoredAt`.
  The holder-state codec is untouched (3). Golden fixture
  `test/adapter-fixtures/ack-state-direct-refused.json`.
- **License.** The library is licensed under the Apache License 2.0
  instead of CC BY 4.0. Versions up to 0.9.0 keep CC BY 4.0.

## 0.9.0

Takes up the Delivery Contract 0.84, Membership Tasks 0.21, Access 0.58,
Message Tasks 0.2 and the VTI Mediator Adapter Profile 0.27: every
Trust Task type is named under `https://real-life.org/trust-tasks/spec/`
(Delivery RLTP-DEL-3010). A wire break, so a minor version: a document
this version sends is unknown to a 0.8 holder, and a document under the
earlier names fails the document profile here (`failed(malformed)` at
stage 5). Nothing accepts both forms.

- **Type URIs.** `ACK_TYPE`, `PROFILE_TYPE`, `MESSAGE_TYPE`,
  `STAR_TYPE`, `GROUP_STAR_TYPE`, `ANCHOR_MAPPING_TYPE`,
  `CONTINUITY_PROBE_TYPE`, `CONTINUITY_MAPPING_TYPE`, the encounter,
  membership and introduction types, the library's own `x-` forms and
  `CARRIER_ROLE_URI` carry the `/spec/` segment; every module builds them
  from one prefix (`task-uri`).
- **Schemas.** The bundled schemas (`SCHEMAS`, the generated `wire`
  types) follow `schemas/`: the document profile's `type` pattern takes
  the slug grammar of the framework under `/spec/` and excludes the
  reserved slugs; the payload schemas' `$id`s are the new Type URIs.
- **Refusal codes.** `ReceiverRefusalCode` takes the terminal codes of
  `trust-task-error/0.5`: `unsupportedVersion`, `permissionDenied`,
  `cancelled` and `taskFailed` join the six (profile RLTP-VTI-5020). The
  stored state accepts them (codec 3, an added enum value).
- **Storage.** The codec stays 3 and nothing migrates. A state written by
  0.8 names its types in the earlier form; `decodeState` refuses it as
  `codec-type-uri` (a new `StateCodecErrorCode`), fail-closed, so no 0.9
  holder opens it or sends its documents on. The app discards it. Only
  the places that hold a document's type are read (outbox items, a
  received or issued invitation, the invite and accept of buffered
  evidence), never text a person wrote.
- **Counterpart refusals** (profile RLTP-VTI-5010 to 5030), in
  `./adapters/vti-mediator`: `readTrustTaskError(doc)` reads a
  `trust-task-error/0.5` document by its form, totally (null for anything
  else), into a verdict: refused with its code (an extended code and a
  retryable code marked not retryable as `taskFailed`), retry with its
  `retryAfter`, answered (`idConflict`), or none (`expired`).
  `receiverRetry(id, retryAfter)` takes a retry: no port transition, and
  no attempt of the submission before `retryAfter`, within this adapter
  instance; the give-up horizon still ends it. `retryAfter` is read as
  RFC 3339 allows it (either case of `T` and `Z`, a leap second, any
  offset), and `message` is bounded at 1024 code points, as the registry
  schema's `maxLength` counts. `TRUST_TASK_ERROR_TYPE` names the read
  type.

## 0.8.0

Takes up the VTI Mediator Adapter Profile 0.25 (§1b, the delivery hint)
and Encounter 0.31.1: a card carries the hints by which its side is
reachable in the relationship the card opens. A minor version: the
public API grows (`CarrierOffer`, a new `ActError` member, new
`RelationshipView` fields, three adapter exports); the storage format
does not change.

- **The carrier offer** of `show` and `scan`: `carrier: {nonce,
  deliveryHints}` (new type `CarrierOffer`). `nonce` is the
  relationship's carrier nonce N, 32 bytes the app draws fresh (Identity
  §7a.3); `deliveryHints` are the hints the app built from the wire
  identities its adapter derives from N. The displayed card (`show`) or
  the scanner's sent card (`scan`) carries the hints under its proof.
  The library interprets no hint. The offer is act input: bound and
  journaled with the act, so a repeat under the same actId answers the
  same card and another offer under it is `actid-conflict`.
- **N in the register** (`register.carriers`, generation 1) under the
  relationship the card opens: at `show` already, as the card's pair
  label enters the register before display (Encounter 4110); a card that
  ages unscanned leaves its entry, as it leaves its label. At `scan`
  under the scanner's fresh relationship. The storage format is
  unchanged (codec 3).
- **Refusals**: more than eight hints or a hint over 512 characters
  (Encounter RLTP-ENC-6090) is `card-invalid` with `ref`
  `RLTP-ENC-6090`; an offer without a hint, or with a hint that is no
  string, is `card-invalid` without a `ref` (an empty offer announces
  nothing; a card without hints needs no offer, 6080); a nonce that is not 32 bytes in canonical base64url,
  or that the register already holds as a carrier or pair nonce, is the
  new code `carrier-nonce-invalid`. Nothing commits on a refusal.
- **The view**: each `RelationshipView` names the relationship's
  canonical carrier-nonce entry (`carrierNonce: {nonce, generation}`) and
  the counterpart's hints from the card of the enactment that opened it
  (`counterpartDeliveryHints`), as signed. A re-encounter chained into
  the relationship changes neither (profile RLTP-VTI-1230). Without an
  offer both are absent.
- `cardBody` takes `deliveryHints`.
- **The adapter builds and reads the hint** (`./adapters/vti-mediator`,
  below the port line): `deliveryHint(rootIkm, C, N)` derives this
  side's connection DID and egress identity from (root, `C`, `N`), as
  the factory derives the instance's trio (derived, not supplied), and
  gives its hint (RLTP-VTI-1210: the JCS form of the `TSPTransport`
  entry);
  `readDeliveryHint(hint, C)` reads one hint strictly (1210, 1220: JSON,
  byte-equal to its JCS form, exactly the four members, both identities
  canonical Ed25519 `did:key` that decode to `0xed01` and 32 bytes,
  `serviceEndpoint` = `C`) into `{connectionDid, egressDid, carrier}` or null;
  `readDeliveryHints(hints, C, self)` reads a card's list as the side
  `self` (its own connection DID and egress identity): a hint naming one
  of them is ignored (RLTP-VTI-1227), then exactly one hint for `C`
  (1225), else null. Both readers are total (RLTP-VTI-1220): any input
  answers null or the complete identities, nothing throws — a hint that
  parses but has no JCS form (a lone surrogate) included; tested over the
  vector's corpus and 20 000 seeded mutations. The app passes the
  identities to the wire (`peerDid`, `peerEgressDid` of the binding),
  which refuses a counterpart identity that is one of its own.
- **No change of N.** The library offers no rotation of a carrier nonce
  (Identity §7a.3, `generation + 1`) and no replacement after loss:
  `register.carriers` is written once per relationship, at `show` or
  `scan`. The profile carries none either (RLTP-VTI-1245). With one
  writer of the register per holder, as in this library, `carrierNonce`
  is the `N` whose identities the counterpart saw; two devices writing a
  first `N` apart would make that untrue (profile Open Issue 13). A
  relationship chained into another is no `RelationshipView` of its own
  (only an id in `chainedFrom`) and shows no `carrierNonce`: the app
  closes the adapter instance of a relationship once its id appears in
  another relationship's `chainedFrom` (RLTP-VTI-1230).

## 0.7.0

Takes up the VTI Mediator Adapter Profile 0.24: the sending form of §3a.

- **Two sending modes** (RLTP-VTI-3110 to 3140): `SendMode` is
  `'routed' | 'egress-session'`. Every adapter instance starts in
  `routed`; `MediatorWire.deposit(accessToken, bytes, egressDid, mode)`
  now receives the mode of each deposit, read at the hand-over, so an
  attempt begun before a switch ends in the mode it began in. A wire may
  offer `queueEmpty()` (true when the mediator holds nothing more for
  the connection). Closed: a wire without it never completes a
  collection, and the adapter over it never switches. The consumer a
  wire registers with `onDeliver` now answers a boolean: whether the
  adapter took the frame (buffered, already held, or absorbed); `false`
  (above `max-queue-bytes`, or a retired instance) leaves the frame with
  the mediator, and a wire does not take its queue for drained until the
  frame is offered again.
- **The send state** (RLTP-VTI-3130), per relationship: the mode and the
  **open routed deposits** (`SendState.open`, each with digest and
  acceptance instant): every document (an entry of kind `document` filed
  by `reconcile`) accepted in `routed` and not yet answered.
  Acknowledgements are no open deposits, so a side that only
  acknowledges never switches by the deadline (profile Open Issue 9). A
  document's acceptance instant is the adapter clock (the last port
  instant) when its deposit resolved; without a port call in between it
  is the hand-over instant. The send state travels in `AckState.send`
  (new type `SendState`); a restore checks it fail-closed: exactly `mode`
  and `open`, a known mode, each entry exactly digest and acceptance
  instant, finite and not after the restore instant, each digest once,
  nothing open in `egress-session` — any other field is refused, not
  ignored. A snapshot without it starts in `routed`. `sendMode` reads the
  current mode. A `submit()` without a digest opens nothing. An open
  deposit falls `routedAckDeadlineMs` plus `duplicateWindowMs` after its
  acceptance, also where no switch check runs; a restore cuts such
  entries instead of refusing them. A routed attempt accepted after the
  switch enters nothing.
- **Absorption for the give-up horizon** (profile §2, §4): the adapter
  absorbs a byte-identical copy of a concluded item only within
  `give-up-horizon` of its conclusion (or while an acknowledgement for it
  is on the wire); a later copy is a new item for the holder, whose
  absorption answers it with the stored acknowledgement (RLTP-DEL-6330,
  6335); its new conclusion sets the conclusion instant anew. Buffered
  and outstanding go before concluded, so a redelivery of such a copy is
  ignored while the holder has it. The entry and its ack intent stand for
  the duplicate window; while such a later copy waits in the buffer or is outstanding,
  the standing intent is not sent, so it never deletes the copy before
  the holder concluded it (hand off → await → ack).
- **"Nothing pending" is the binding's statement** (RLTP-VTI-7150):
  `queueEmpty()` true; without it, no switch.
- **Answers and switch**: `acknowledged(id)`, `receiverRefused(id, code)`
  and the new `answered(digest, now)` (an answer the holder hands a later
  instance: a valid acknowledgement, a validated refusal or a validated
  `idConflict`) answer the open deposit of that document's digest; a
  verdict that outruns the acceptance (`answered` included) keeps the
  document from being opened. An open acknowledgement is answered by nothing. Each answer
  settles its own deposit only. `advance` switches one way to
  `egress-session` when an open routed deposit was accepted
  `DECLARED.routedAckDeadlineMs` (72 h, equal to the give-up horizon) or
  more ago, checked only after the instance concluded a collection that
  left nothing pending (an empty collection counts; `queueEmpty()` true,
  nothing buffered or outstanding) and only while nothing is pending
  again at the check, so an acknowledgement that arrived since is
  collected and reported first. A deposit the wire refuses with the new
  `WireError` kind `'routed-refused'` (a validated refusal of the routed
  form) switches at once; the submission stays
  `awaiting-transport(carrier-refused-retriable)` and goes in
  `egress-session` at its next hand-over. This holds for an attempt the
  holder withdrew while it ran as well: the refusal is evidence about the
  mediator, not about the document. At the switch the open deposits
  leave; nothing returns to `routed`. An accepted submission is never
  deposited again; one still in the holder's custody goes in the new mode
  at its next hand-over (RLTP-VTI-3135, 7130).
- **What the host owes**: the reports a collection carries are applied
  before its `conclude`, at the latest before the next `advance`, since
  the switch check counts them as applied. A host that persists only
  `concluded` and `pending` starts every opening in `routed` with nothing
  open, so a relationship whose openings last less than 72 hours never
  switches by the deadline; the mode in a restored snapshot is as
  trustworthy as the host's store.
- **`depositAddressing(mode, self, peerConnection, carrier)`**: the
  addressing of both layers and the session per mode, as
  `vectors/vti-routed-addressing.json` states it (RLTP-VTI-1110, 1120,
  3110, 3115, 3120); the wire binding packs from it.
- **The app's transport contract**, stated and tested (it held before):
  after a withdrawal by `reconcile` the adapter starts no deposit for that
  submission, and an outcome that resolves late changes nothing, the send
  state included, except a validated refusal of the routed form, which
  switches; a wire call already running cannot be recalled and may
  still land at the mediator (profile §6), and the copy that arrives is a
  duplicate the receiver absorbs (Delivery §6.2). Every deposit is a
  submission with an id of its own, a duplicate's answer included; the
  report handed to the holder carries the digest, and the app pairs it
  with its deposit through the submission id it polls.
- Breaking for wire implementations: `deposit` takes the mode as its
  fourth argument. `AckState` gains the optional `send`.

## 0.6.1

One actId, one result.

- **`replay(actId, when)`**: the journaled result of a human act without
  the act — `{ok: true, result: {actId, commitSeq, at, events, outbound}}`,
  each document of the act with `live` (whether a repeat at `when` would
  hand it out), or `{ok: false, code: 'unknown-act'}` (`actid-missing` for
  an empty id). For `sendMessage` the `message.sent` event carries the
  `mid` and the `digest`; `at` is the commit time the message's `sentAt`
  was taken from. A pure read in the holder's queue: nothing runs, nothing
  is given up, nothing commits, lastWhen included; no key is used, so it
  answers on an opening whose keys are locked. New types `ReplayResult`,
  `ActReplay`, `ReplayOutbound`.
- **The rule, stated and tested** (it held before; the engine takes one
  path for every human act, and the tests cover `sendMessage`, `show`,
  `scan`, `setProfile`, `foundGroup`, `block`, `unblock` and `trust`): a repeat under a journaled actId answers the
  journaled events — for `sendMessage` the same `mid` — whatever the clock
  says (ahead, set back), across `close()` and a new opening, with keys
  that answer nothing, and after a commit whose outcome was unknown; it
  never mints a second `mid`. Another input under the same actId stays
  `actid-conflict`.
- **The journal keeps an act as long as its documents' completion**: the
  retention max(P90D, the retry horizon) now runs from the act's commit
  and from the last step of each of its documents (delivered or failed),
  whichever is later; a document not yet terminal keeps the act. Before,
  it ran from the commit alone, so an act delivered late left the journal
  while its delivery status stayed. The bound is in holder time and of
  time, not of count: one entry per human act, removed by the tick that is
  due. A clock set ahead by more than the retention ends it early in real time; `replay` then answers `unknown-act`, and
  a repeat under that actId would be a new act. An app asks `replay`
  instead of repeating an act blind.
- **Fixes**: a tick that drops journal entries keeps an entry whose actId
  is `__proto__` as an own member (it set the prototype of the kept
  journal, and the commit failed the codec); the settling after an
  `unknown-commit-outcome` counts the act as landed only when the journal
  holds it with the same events, not another opening's commit of the same
  actId at the same commitSeq; an act that issues documents names in
  `nextDueAt` each one's first retry or send deadline, whichever comes
  first (a repeat names its live documents' the same way), so a holder
  whose timer had run out reaches the retries, the give-up and the
  journal's end on the timers alone. An act without documents names no
  journal deadline; the next `resume` names its entry's end, a `tick`
  does not.
- The state and codec 3 are unchanged: the journal was already part of the
  stored state.

## 0.6.0

Takes up Delivery Contract 0.83: the holder keeps custody of what waits
for transport, and only an open, resumed opening hands anything over.

- **Custody** (RLTP-DEL-6120 to 6135): `pendingTransport(when)` names
  what the holder keeps for transport, after this opening's first
  completed resume (else `{ok: false, code: 'not-resumed'}`): every
  outbox document neither terminal nor accepted, the ones the adapter
  reported `awaiting-transport` included, and every unsent ack, each with
  its envelope, recipient, `since` (first submission), `notAfter` (the
  horizon or the type's sender lifetime, whichever first), `held` and
  `nextAttemptAt`; none past its deadline, whether or not a resume has
  recorded the give-up. Entries are deep-frozen and issued to the
  opening. `handOver(entry, when, start)` re-reads the store and, for an
  entry this opening issued that is still pending, unchanged and before
  its deadline, calls `start` inside the holder's queue: the check and the
  start of the deposit are one step. `mayHandOver(entry, when)` is the
  check alone, and authorizes nothing afterwards. Both read at
  max(when, lastWhen): the holder's time never runs back. A resume that throws, the settling of an earlier commit
  included, withdraws the opening's authority until one completes. One
  opening per store at a time is the app's to keep: two openings are not
  serialized with each other.
- **A duplicate's answer** (RLTP-DEL-6330): a duplicate makes an answer
  due, stored with the ack (`answers`, `answerDue`) and so kept across a
  lock; `pendingTransport` offers it as a `resend` entry numbered by it,
  beside the ack's retries and independent of their state, with the
  effect's retention as deadline. The begun hand-over ends it (a commit);
  a duplicate arriving while one is due is answered by it (the same
  bytes), the next one after it makes the next due. A duplicate therefore
  commits that answer (else, as before, lastWhen only).
- **The opening ends**: `await close()` (a lock, the end of a process),
  resolved once the operation running at the call has finished; only then
  may the next opening start. Every
  later call rejects with `InfraError('closed')` (a new code),
  `mayHandOver` answers false, `closed` says so. The next opening is a new
  `createHolder` over the same store.
- **Acks** (RLTP-DEL-6330, 6335): an `awaiting-transport` report on an
  ack no longer marks it sent; it records `held`, resume stops re-offering
  it and `pendingTransport` keeps it. `accepted` or `delivered` marks it
  sent (`sentBy: 'accepted'`), `failed` gives it up (`'failed'`), the
  horizon ends its retries (`'horizon'`). Sent or not, it stays with its
  effect until the effect's retention; a duplicate re-sends it once
  without new retries.
- **Codec 3, a clean cut**: `StoredAck.sentBy` is `accepted | failed |
  horizon`, present exactly when sent, `held` only while unsent, and the
  answers (`answers`, `answerDue`). Codec 3 replaces codecs 1 and 2
  without a migration: neither ever held a rolled-out app's state, so a
  state of either is refused as `codec-unknown`. Removed: the migrations
  1 → 2 and 2 → 3 (`MIGRATIONS` is empty), the codec-1 and codec-2
  validators, `schemas/holder-state-v1.schema.json`,
  `schemas/holder-state-v2.schema.json`, the types `HolderStateV1` and
  `HolderStateV2`, and their fixtures and generators. New:
  `schemas/holder-state-v3.schema.json`, `HolderStateV3`, fixtures
  `state-v3*.json` (generated, reproduced in `npm test`).
- **`./adapters/vti-mediator`**: `reconcile(view, gate, now)` replaces
  `submitOutbound`. It files the entries of the view not yet filed and
  withdraws every submission before the trias whose digest the view no
  longer names; each deposit starts inside `gate.handOver` (the holder),
  after the adapter's own re-check (retired, withdrawn, past the trias,
  past the entry's deadline or its horizon): the holder's no withdraws,
  an error skips the attempt. Its give-up horizon counts from the entry's
  `since`; an entry taken over past it is given up at once, never
  attempted. A `resend` entry is a submission of its own. One adapter
  serves one opening: bound to the holder of its first reconcile, it
  refuses another, and the next opening gets a new adapter. It keeps no
  custody of its own.
- Tests: the custody scenarios (`test/transport-custody.test.mjs`, among
  them the open counter-probes of the store-launch reviews) and seeded
  interleavings of locks, the end of a process, hand-overs and acks with
  every cell reached (`test/transport-interleavings.test.mjs`).

## 0.5.0

Takes up Message Tasks 0.1, Delivery Contract 0.82 and Membership Tasks
0.20.

- **Messages** (Message Tasks 0.1): `sendMessage(contactId, text,
  {when, actId, replyTo?})` sends a `message@1` on a ready, unblocked
  relationship (refused as `not-ready`, `blocked` or `message-invalid`;
  event `message.sent` with the mid and the document digest). Reception
  runs the stages of Delivery 6.2: the MAC under `k_msg`, the age bound
  (`failed(stale-issuance)`) and the future bound on the holder's time
  mark, the completion record per tuple (no new effect for a known body,
  equivocation refused), the inbox entry committed with the cache entry
  and the acknowledgement. `inbox()` lists the messages not yet taken
  over, in display order; `takeMessages(ids, {when})` takes them over.
  `ContactView.canMessage`. The pure forms (`messageKeyOf`,
  `messageMac`, `messageProblem`, `MESSAGE_TYPE`, …) are exported from the
  root.
- **The block** (Message Tasks 6): `block(contactId)` and
  `unblock(contactId)`, chain-level state of every relationship of the
  entry, kept through chaining, merge and split; event `contact.blocked`,
  `ContactView.blocked`. Under a block messages are discarded and
  invitations declined into the register of declined invitations,
  silently and acknowledged; the holder's own messages, invitations and
  introduction acts toward a blocked relationship are refused. The
  treatment of the Trust Layer's types waits for that layer's next
  casting.
- **Invitations** (Membership Tasks 0.20 §3.1): attributed to the
  relationship of their prelude binding, or to none; at most 20 new
  credential digests per relationship and day; one surfacing per
  credential digest, decided with the register and the permanent record
  of surfaced invitations.
- **The prelude** (Membership §3.5): the registered types
  `membership-prelude-request/0.1` and `membership-prelude-reply/0.1` with
  the binding `membership-inviter@1`, kept per relationship for its life;
  genesis digests compared by their bytes. **Breaking:** a holder of 0.4.0
  sends `x-membership-prelude-*`, which 0.5.0 refuses as `unknown-type`.
- The inviter admits without a human act only before
  `validUntil + membership-skew + P90D` (Membership 3282).
- **Delivery 0.82**: the transient disposition `failed(rate-limited)`
  (nothing committed, no ack, no cache entry, evaluated afresh when
  delivered again); an outbound may carry its type's sender lifetime,
  after which resume moves it to `failed(task-expired)` and never hands it
  out again — for a message `sentAt + P179D`, after any retry horizon
  (at most P90D), so an undelivered message fails as
  `failed(expired-by-adapter-policy)` first.
- `./adapters/vti-mediator`: `conclude(collection, now, {keep})` leaves
  transient items unconcluded and offers them again; `concludable(result)`.
- **State codec 2**, with a pure migration from codec 1 (no block, no
  rate, no record, no inbox; the ready tuples read from the state; every
  received invitation counted as surfaced), its non-normative schema
  `schemas/holder-state-v2.schema.json` and the type `HolderStateV2`, and
  golden fixtures reproduced in `npm test`. The codec 1 fixtures are
  frozen as 0.4.0 wrote them and migrated in the tests.
- Closed unions grown: `ActError` (`blocked`, `not-ready`,
  `message-invalid`), `ReceiveFailure` (`rate-limited`), `HolderEvent`
  (`contact.blocked`, `message.sent`, `message.received`), the outbox's
  failure reasons (`task-expired`), the entropy purposes (`message.mid`).
- Engine (for modules): `keepKeys(state, when)` gets the tick's time; the
  module hook `accepted` runs in the stage-9 transaction of every unique
  document.
- Tests: the scenario set of Message Tasks §10.2, the race of #103 on two
  engines over one store, and a seeded interleaving generator over
  messages, the block, take-over and the record's retention.

## 0.4.0

- `createHolder`: one person's device state behind typed human acts
  (`{when, actId}`, journaled), `receive`, `report`, `resume` and `tick`,
  with the views `contacts`, `contact`, `groups`, `profile`, `prompts`,
  `deliveryStatus` and `subscribe`. Results are a closed union with rule
  references; events are a closed union, issued after the commit.
- Ports: `Store` (compare-and-swap), `KeyProvider` (`seedKeys` by default),
  `Entropy` by closed purpose, `Log`, `Access`, `RetryPolicy`,
  `DeliveryReport`, pure-JSON `Outbound`. `storeContract` is the suite a
  Store adapter passes.
- Modules on the holder: identity (the register, device names, the
  community anchor's rotation over the Log port), trust (the trust act and
  the classes, the anchor mapping, the star and the group star, merge,
  split and departure, continuity, `profile@1`, the duties), encounter
  (`encounter-scan@0.25` with both paths), membership (founding, prelude,
  invite, admission, welcome, `vouch@2`) and introduction (Trust §8, three
  roles).
- Delivery: stages 1–9 once per envelope through a task register, the
  completed-effect cache with stored acks, the outbox with the status
  trias, retry by backoff, give-up at the horizon.
- State codec 1 with golden fixtures (`test/fixtures/`) and a
  non-normative JSON Schema (`schemas/holder-state-v1.schema.json`) with
  the generated type `HolderStateV1`; a newer codec is `codec-newer`, a
  codec without a validator `codec-unknown`.
- Entry points: the root, `./testing`, `./internal`,
  `./adapters/vti-mediator`. `visibility` and `ceremony` carry pure wire
  builders and verifiers only. There is no `./probe` entry point.
- Invariant predicates over every commit (`invariants: true`) and a
  generator over random sequences of acts on two and three holders.
