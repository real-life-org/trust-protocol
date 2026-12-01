# Direction: groups

**Not built, not normative, may change.** Dated 2026-12-01.

This note says where the group model of RLTP is heading, what has been
tried, and what is open. It is not a specification, and no wire format in
it is decided. What holds today is the library and
[`spec/status.json`](../status.json). The published
[Access Layer](../access-layer.md) is a frozen draft; most of it is not
built, and where it and this note differ, this note is the current
thinking.

The note is public on purpose. A group model that other stacks are meant
to connect to should be worked out where others can read it, object, and
take part ([Taking part](#taking-part)).

## What runs today

<!-- now:groups:long -->
The library runs stage 1 of the group log: founding, admission by invitation and acceptance, and leaving, with the log exchanged along the invitation edges. Removal (`member.remove`), rule changes, epoch transitions, device cards and the conflict rules for removal and rule changes are not built ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).
<!-- /now:groups -->
<!-- now:group-conflicts -->
In the library, two admissions of the same person made at the same time both stand and make one member. A leave at the same time as an admission of the same person, a case these rules leave open, is read as the leave winning. Removals and rule changes, and their collisions, are not built.
<!-- /now:group-conflicts -->
<!-- now:group-keys:long -->
The library builds neither key distribution nor key state transitions such as rotation; its group log uses the exchange and ingest admission of Replication §4.4 and §7, without a registered replication adapter ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).
<!-- /now:group-keys -->

## What a group is

A group is a log of signed entries that every member holds and verifies.
There is no owner and no service that decides membership: whoever holds
the same entries computes the same members and the same rules.

These properties are the ones the model does not give up:

- **Entries are operations.** An entry says "admit Bob" or "Carol leaves";
  the state is computed from the entries that count.
- **An entry names every entry it builds on.** Two members without a
  network can both write. Their entries have the same predecessor, and
  both stand.
- **Position decides.** Whether an entry counts follows from the entries
  it builds on, never from a clock and never from a service. Where two
  entries collide, a rule decides, the same for everyone.
- **Rules per group.** Who may admit, remove or change the rules is part
  of the group's state. There are no built-in administrators, and no
  signing key held on behalf of the group.
- **A group starts on one device**, without a service.

Everything else is open to alignment with what others use: the encoding,
the form of identifiers and proofs, the names of fields.

## Assumptions of the published text that are under review

- The log carries authority only (membership, rules); content lives
  outside it.
- Operations have names and an envelope of their own (`member.add`,
  `rltp-access/0.25`).
- A decision of several members is one operation with several signatures.
- A service learns membership through views in a form of their own
  (`rltp-access-view/0.24`).

New work should not treat these as lasting.

## Where it is heading

- **Everything in a group is a log.** Authority first, then content, in
  the same log. Whether an author could write is checked at the entry's
  position. Where several members change the same content, the rule that
  merges their changes is part of the log: for short fields the last
  change in the order of the log holds.
- **Entries are Activity Streams 2.0 activities.** Each entry is an
  activity for one operation, signed once by its author ([FEP-8b32],
  `eddsa-jcs-2022`), with one property Activity Streams does not have:
  the entries it builds on. Its identifier starts with the author's DID
  and names no server ([FEP-ef61]).

  | Operation | Activity |
  |---|---|
  | founding | `Create` of a `Group` |
  | admission | `Accept` by the invitee, embedding the inviter's signed `Invite` |
  | leaving | `Leave` |
  | new item, change of an item | `Create`, `Update` |

- **A decision of several members is several entries**: a proposal, and
  one approving entry per member. The group's rule counts the approvals.
- **Who may change an item is a rule of the group**, not a right of its
  creator alone.
- **The log is a piece to share.** No existing standard has a signed log
  with several predecessors and rules for collisions; other projects have
  built or are building the same shape, [NAOMS] among them. The aim is a
  common form, not a format of our own.
- **What a group shows to the outside is its own choice**, from nothing at
  all to a published member list. Whatever it shows is derived from the
  log: the log decides, the outside sees a result.
- **Apps do not see the group model.** They work against an interface
  (groups, rooms, membership with a state, a few verbs, and what the user
  can do here) with one adapter per group model, so that the same app uses
  a group of this kind beside a community of another stack.

## What has been tried

Two test benches in
[`port-experimente`](https://github.com/real-life-org/port-experimente),
each with notes on what it shows and what it leaves out:

- **Entries as activities**
  ([`src/lab/gruppenlog-as2`](https://github.com/real-life-org/port-experimente/tree/main/src/lab/gruppenlog-as2)).
  Founding, admission and leaving are read with the membership rules of
  today's library. Creating and changing an item, and the merge per
  field, are additions of the bench. For one set of eight entries, all
  40,320 orders of arrival give the same state. A Fediverse library
  (Fedify) verifies the entries without a network. What the bench shows
  about that form:
  - A proof by anyone but the author is refused: every proof has to be by
    the DID in the entry's identifier. Fedify accepts two proofs by that
    same DID; taking exactly one is the bench's rule.
  - When Fedify reads an entry and writes it back, it writes identifiers
    under another scheme (`ap+ef61://` for `ap://`), and the proof no
    longer verifies. The values of an entry have to stay as signed; the
    JSON formatting may change, since the proof is over the canonical
    form (JCS).
- **A group's view chain as a `did:vh`** (same directory). A numbered
  chain of statements "these are the group's current keys", each signed by
  a quorum of the one before, written as a [VH log] with the members as
  witnesses. It resolves as the group's DID, and the signatures need not
  come at the same time. The log format is wider than the rule of the
  Access text in two places (a member a view removes may sign it; a view
  may shrink below its quorum), and with a quorum of one, two members can
  each write a successor that resolves on its own.
- **did:vh against a second implementation**
  ([`src/lab/kennung-log`](https://github.com/real-life-org/port-experimente/tree/main/src/lab/kennung-log)):
  the log of a person's identifier, checked both ways against two other
  libraries.

## Open

- **The group to the outside.** Whether a group has a DID, and whether
  that is the view chain above. How large its quorum is: a majority makes
  a group that many members no longer open unable to update its DID, and
  prevents two versions only while every member refuses a second signature
  on the same predecessor; a small quorum needs readers that compare
  copies.
- **Who issues for the group**: a proof of membership, a member list, a
  signature as the group. Candidates read so far: member keys in the DID
  document, credentials per member, [Recognized Entities].
- **Key agreement.** [MLS] or BeeKEM ([Keyhive]). Both run in a bench
  behind the same port. Fixed is only that the log says which key changes
  count and in what order.
- **Removal with a key change**, as one step.
- **Encoding and sealing**: JSON with JCS or CBOR; whether an entry is
  readable to anyone who is not a member.
- **The form of content entries.** One sample from the bench: 1,000
  changes of one field, 13 characters of content each, one predecessor
  each. There an entry is about 1.2 KB, of which the content is 13 bytes:
  the proof takes about 360 bytes, the identifiers 450 (about 115 more
  for each further predecessor), the context repeated in every entry 207.
  That is what an entry costs beside its content; a longer content adds
  its own length. Signing and checking took about a millisecond each in
  that run, on one laptop. For membership none of this matters. For
  content, one entry per saved item or message adds up. An estimate, not
  built: the same fields as raw bytes (a 32-byte key, 32-byte hashes for
  the group and the predecessor, a 64-byte signature, a type) come to
  about 200 bytes beside the content, about a fifth of the sample's
  entry. Open: whether content takes the same JSON form as membership, a
  compact form with the same meaning, or both side by side.
- **The size of the log over time.** Three different means, none worked
  out: a snapshot of the state with the entries after it, for a new
  member; dropping the content of old entries while keeping the entries;
  bundling many small changes into one entry. A snapshot raises two
  questions: whom a new member believes it from (the same question as for
  the group to the outside), and from when an entry that builds on old
  entries no longer counts. The published Replication Contract allows a
  snapshot only through a registered, verifiable profile and registers
  none.
- **When the form of the entries changes** in the library: once there is a
  shared understanding with others who build on the same shape.

## Related work

[VH log] and did:vh, for logs with one predecessor; [Activity Streams 2.0];
[FEP-8b32] and [FEP-ef61]; the Social Web Community Group's drafts
[Groups in the ActivityPub ecosystem][swicg-groups] (a group as an actor on
a server, membership as a record with a state, rules as data on the group)
and [MLS over ActivityPub][swicg-mls]; [Recognized Entities]; [MLS];
[Keyhive]; [NAOMS], whose groups are a log of the same shape.

## Taking part

Questions, objections and other group models to test this against are
welcome as issues in
[this repository](https://github.com/real-life-org/trust-protocol/issues).
Useful in particular: a case the properties under
[What a group is](#what-a-group-is) cannot carry; a standard this note
should build on and does not name; a group model the interface for apps
should be checked against. The benches are open for pull requests.

[FEP-8b32]: https://codeberg.org/fediverse/fep/src/branch/main/fep/8b32/fep-8b32.md
[FEP-ef61]: https://codeberg.org/fediverse/fep/src/branch/main/fep/ef61/fep-ef61.md
[VH log]: https://swcurran.github.io/VH-Log/next/
[Activity Streams 2.0]: https://www.w3.org/TR/activitystreams-core/
[swicg-groups]: https://swicg.github.io/groups/
[swicg-mls]: https://swicg.github.io/activitypub-e2ee/
[Recognized Entities]: https://www.w3.org/TR/vc-recognized-entities-1.0/
[MLS]: https://www.rfc-editor.org/rfc/rfc9420
[Keyhive]: https://github.com/inkandswitch/keyhive
[NAOMS]: https://www.naoms.dev/
