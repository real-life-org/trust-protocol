---
title: Foundations
description: What a protocol developer needs to know before reading the RLTP specifications. Identifiers, credentials, trust, Trust Tasks, groups, and the two service ports.
specs: [encounter-layer, identity-layer, delivery-contract, access-layer, membership-tasks, message-tasks, trust-layer, personhood-predicates, replication-contract, adapter-vti-mediator, succession]
---

<!-- spec-box -->
:::note[Design and status]
This page describes the frozen specification texts. What the library builds of them:

<details>
<summary>The 11 specifications this page rests on</summary>

- [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md): built; its ceremony is superseded in the app
- [Identity Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/identity-layer.md): partly built; direction changed
- [Delivery Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/delivery-contract.md): built, with the gaps listed
- [Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md): mostly not built; the stage-1 group log is built
- [Membership Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md): mostly built; one part built differently, two in part
- [Message Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/message-tasks.md): partly built
- [Trust Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md): built, with the gaps listed
- [Personhood Predicates](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md): not verified
- [Replication Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/replication-contract.md): not built as a contract; parts used by the group log
- [VTI mediator adapter](https://github.com/real-life-org/trust-protocol/blob/main/spec/adapter-vti-mediator.md): built, with the differences and gaps listed
- [Succession](https://github.com/real-life-org/trust-protocol/blob/main/spec/succession.md): parked; direction changed

</details>

Details, part by part: [Specifications](/reference/specifications/) and the status block at the top of each document.
:::
<!-- /spec-box -->

## What RLTP is

RLTP records encounters: two people meet, each verifies the other,
and each verification becomes an immutable
verifiable credential held by the person it is about. A [group](term:Group) is a
place rather than a certificate: an encrypted document replicated on
every member's device, with its own [log](term:AuthorityLog) of who joined, who left and
which [rules](term:Policy) apply. Delivery and replication are services behind
ports, so the specification names no transport and no CRDT.

Specs: [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md) ·
[Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md)

## Identifiers

In the published Identity Layer, a person keeps one secret, a BIP-39
mnemonic with the English wordlist, and every identity is derived from its
seed, one **[anchor](term:Anchor)** per context. <!-- now:identity -->With the library's default key provider `seedKeys`, the person's anchors are derived from a root seed given as bytes, which the Identity Layer text (§4) derives from the words; each anchor is a `did:key`, and an app may bind another key provider.<!-- /now:identity --> The Identity Layer text names these contexts:

| Context | Label | DTG scope |
|---|---|---|
| One relationship-creation act (encounter, introduction, founding a group) | `pair/<digest of a fresh 32-byte nonce>` | `pairwise` |
| One group; the one of a person's own personal community is the anchor they share when they trust someone | `group/<genesis digest>` | `directed` |
| One public persona | `persona/<name>` | `public` |

The DTG scope is the correlation scope a holder declares for an
identifier: `pairwise` is known to one counterpart, `directed` to a
set the holder chooses, `public` to anyone. A [pair anchor](term:PairAnchor) is
`pairwise`; a [member anchor](term:MemberAnchor) is `directed`, because every member of
the group can correlate it; a persona is `public`, because its
profile is meant for everyone. <!-- now:personas -->The library derives a persona's anchor from its `persona/<name>` label; no holder act creates or uses a persona.<!-- /now:personas -->
Whether RLTP also needs personas toward a chosen set is an open question;
in the specification texts that role falls to the member anchor.
The Trust Tasks framework knows no `directed`: a task type declares an
identifier that several counterparties recognise as `public`, so the
types whose parties are member anchors declare them `public`, with the
group as the bound
([Membership §3](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md#3-registered-task-types)).

Further derivations have no social surface: a service identity per
group, a carrier identity per relationship and carrier, and a
recovery context for the person's own encrypted state. <!-- now:derived-identities:long -->The library builds the carrier identity and a provisional service identity ([D3](https://github.com/real-life-org/trust-protocol/blob/main/lib/DEVIATIONS.md)), not the recovery context.<!-- /now:derived-identities --> From the
public anchors alone, without the seed, two anchors of one person cannot
be linked.

Each anchor context of the table has an Ed25519 key pair, whose public key is the anchor
as a `did:key`, and an X25519 key for key agreement, carried in the
[contact card](term:ContactCard). Verification needs no network.

For anchors, `did:key` over Ed25519 is the only DID method the Identity
Layer text specifies.
Consumers treat an anchor as an opaque DID, but the schemas pin the
`did:key` pattern, so another method would be a coordinated change. A
`did:key` cannot rotate as an identifier. The anchor of the personal
community rotates outside it: each generation is bound in advance to
the next by a pre-rotation binding, so only the holder of the seed can
produce a valid successor. A verifiable key history for every anchor is
named as open work, its format deliberately not chosen. `did:webvh`
and `did:peer` are not specified as anchors.

In the Identity Layer text, the mnemonic restores keys, not state. Which
groups, personas and relationships exist is a register in the person's
encrypted, synchronized state; with a copy of it, everything returns. <!-- now:recovery:long -->The library implements neither the recovery derivation nor the recovery of a whole identity from the words and a copy of its state, nor the synchronization of that state; it does implement the recovery of a lost carrier entry. A holder continues a person's state over the store that holds it and with access to the same keys, with `seedKeys` the same root seed; a holder over an empty store starts a new state.<!-- /now:recovery -->
The parked Succession draft describes how guardians witness the
transition to a new anchor.

This model is planned to change: an identifier that keeps its name across
a key change, a main device with linked devices, keys generated rather
than derived from the words, and guardians who help restore the same
identity. <!-- now:direction-identity:long -->The library's holder has neither linked devices, generated personal keys nor guardians, and the person's own identity has no identifier with a log. Experimental: a holder built with `login` keeps one identifier with a log for each service the person logs into, under keys derived from the root ([D8](https://github.com/real-life-org/trust-protocol/blob/main/lib/DEVIATIONS.md)), and no act changes the key of such an identifier.<!-- /now:direction-identity --> The
[identity direction note](https://github.com/real-life-org/trust-protocol/blob/main/spec/direction/identity.md) says how, and
[`spec/status.json`](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json) says which parts of the
Identity Layer hold today.

Specs: [Identity Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/identity-layer.md) ·
[Succession](https://github.com/real-life-org/trust-protocol/blob/main/spec/succession.md) (parked)

## Credentials we issue

In the frozen Encounter Layer, Membership Tasks and Access Layer texts,
RLTP issues three credentials, all W3C
Verifiable Credentials 2.0
with closed schemas and three contexts pinned by value (W3C
credentials v2, a DTG context, RLTP v1), verified without JSON-LD
processing. The [encounter credential](term:EncounterCredential) is a DTG Relationship
Credential under DTG Credentials WD 0.6.0: it lists the DTG registry
context v1 and declares `issuerScope: "pairwise"`. The [invite](term:Invite) and
the [vouch](term:Vouch) list the DTG context of Working Draft 01. <!-- now:app-profile:long -->The Web of Trust app connects people with `shared-connect`: the inviter shows a code or sends a link; the steps use the public Trust Tasks `vrc/relationships/propose/0.1` and `vrc/relationships/issue/0.1`, with their `#response` documents, and a decline is a [`trust-task-error`](https://github.com/real-life-org/trust-protocol/blob/17649a8995fd9ecc18c404fb6ee87a907bcc0962/lib/src/shared-connect.ts#L633); the credential each side issues is a DTG `RelationshipCredential` with two contexts, W3C credentials v2 and the DTG registry context v1 ([definition](https://github.com/real-life-org/trust-protocol/blob/17649a8995fd9ecc18c404fb6ee87a907bcc0962/interop/ceremonies/shared-connect.ceremony.json), [vector](https://github.com/real-life-org/trust-protocol/blob/17649a8995fd9ecc18c404fb6ee87a907bcc0962/vectors/shared-connect.json), [app](https://github.com/real-life-org/web-of-trust/blob/af18d3df0e02b1b924df9670076c63b6195f2857/apps/wot-v3/src/adapters/rltp/index.ts#L60-L65)).<!-- /now:app-profile -->

| Credential | Issued when | Issuer → subject | `type` | Proof | Revocation | Schema · vector |
|---|---|---|---|---|---|---|
| Encounter credential | A person verifies the other during an encounter; one per direction | Issuer's fresh pair anchor → counterpart's fresh pair anchor | `VerifiableCredential`, `DTGCredential`, `RelationshipCredential`, `EncounterCredential` | `DataIntegrityProof`, `eddsa-jcs-2022` | Never revoked, never expires: no `validUntil`, no `credentialStatus` | `encounter-credential-0.26` · `encounter-cards.json` |
| Membership invite (VIC) | A member invites someone into a group | Inviter's member anchor → invitee's member anchor | `VerifiableCredential`, `DTGCredential`, `InvitationCredential`, `MembershipInvite` | `DataIntegrityProof`, `eddsa-jcs-2022` | No `credentialStatus`; `validUntil`, default 90 days | `payload-membership-invite` · `dtg-credentials.json` |
| Admission vouch (`vouch@2`) | A member vouches for a candidate's admission | Vouching member's anchor → candidate's member anchor | `VerifiableCredential`, `DTGCredential`, `EndorsementCredential`, `AdmissionVouch` | `DataIntegrityProof`, `eddsa-jcs-2022` | No `credentialStatus`, no `validUntil`; usable only for the one [acceptance](term:Accept) it is bound to | `access-vouch` · `dtg-credentials.json` |

The **contact card** is not a credential. It is a signed
self-description: anchor, key agreement key, and in an encounter a
fresh [challenge](term:Challenge).

An encounter establishes exactly four things: the issuer controlled
their key, the exchange was fresh, a human deliberately verified
the other, and the fact survives as a record. It does not
establish physical presence, personhood, that a name belongs to a
legal person, or trust. Freshness and verification are established
toward the two participants only.

Specs: [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md) ·
[Membership Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md) ·
[Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md)

## How we use credentials

An [edge](term:Edge) between two anchors consists of the encounter credentials
between them, and every view of it is local: outgoing, incoming or
mutual. There is one edge per anchor pair, however many encounters.
An encounter credential is one person's statement that they
verified the other; in a mutual encounter each holds the other's
statement. On its own it proves only that two keys asserted an
encounter, and since anyone can create anchors at no cost, a count of
such confirmations proves nothing by itself. Its meaning arises in
context: for an evaluator who already knows one of the anchors, from
its own encounters or its groups, the confirmation is evidence; for
anyone else it is a claim.

Verification is not trust. Trusting a contact means showing them
context about yourself: an **[anchor mapping](term:AnchorMapping)** reveals, to this one
contact only, that the relationship's pair anchor and the [anchor of
your personal community](term:CommunityAnchor), your one stable identifier, belong to
the same person. Trusting also allows the contact to include you,
blinded, in the **[star](term:Star)** they send to their own contacts, a picture
of their circle that only people who already know you can read you
out of. The mapping is designated-verifier: a MAC under a key the two
share, so the contact can check it but could have forged it, and
nobody else can.

The mapping and the star are two of five **[trust classes](term:TrustClass)**, besides
the group star in a blinded and a sealed form and the **[profile](term:Profile)**, a
name with an optional picture and text: trusting someone sends the
classes meant for trusted contacts in one step, and each class can be
switched on its own, per contact and per group.

In the Trust Layer text, meeting the same person again needs no
disclosure: a [continuity probe](term:ContinuityProbe)
after the encounter detects possible earlier relationships from the
shared history. The record side chooses among the matches and chains when
it issues its mapping. The other side chains when it verifies that
mapping. <!-- now:continuity -->In the library, two encounters of the same two people become one relationship without a chooser: a side whose counterpart's probe names a tuple it holds hands over a continuity mapping (`continuity-mapping/0.2`) over the two tuples, and a side joins two tuples into one relationship once it has verified the counterpart's mapping over them. The two sides may join at different times; a message is taken on any tuple of the relationship meanwhile. The chaining of §6a.4 (one chooser, `continuity-mapping/0.1`) is not run. Details: the header of [`lib/src/trust/recognition.ts`](https://github.com/real-life-org/trust-protocol/blob/main/lib/src/trust/recognition.ts).<!-- /now:continuity -->

Every artifact belongs to one audience class. Class P covers
statements meant to be shown, such as the encounter credential, the
contact card and the membership document, and these are transferably
signed; class S covers statements about oneself meant for one contact,
the profile and the anchor mapping, proved by a MAC only that contact
can check; class V covers other links between two contexts of one
person, and class D covers statements about third parties, both
designated-verifier, with class D additionally blinded. The
introduction request and reply are the exception in class D: they are
signed, each under a fresh anchor made for the introduction, and name
no standing anchor.

A third party holding both credentials of one encounter can verify
both proofs and the shared [enactment binding](term:EnactmentBinding), and learns exactly
this: two anchors consistently assert an encounter. Whether two
people met, and who they are, stays with those who know the anchors.
The Personhood Predicates text therefore measures confirmations relative
to anchors the verifier already knows (P1, P2) or to the members of a
named group (P3).

Specs: [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md) ·
[Trust Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md) ·
[Personhood Predicates](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md)

## Trust Tasks

In the frozen specification texts, every RLTP message is a Trust Task
document of a private, versioned
type under `https://real-life.org/trust-tasks/spec/`, with in-band
`issuer` and `recipient` anchors and no `expiresAt`; the parties of
`sealed-envelope/0.1` are its carrier's identifiers instead. An unknown type
is rejected, never silently ignored. For the app's ceremony, see
[Credentials we issue](#credentials-we-issue) above.

| Type | Registered in | Purpose |
|---|---|---|
| `encounter-bundle/0.1` | Delivery | the scanner's sent card and credential, in one scan |
| `encounter-credential-delivery/0.1` | Delivery | a credential delivered after the encounter |
| `delivery-ack/0.1` | Delivery | arrival acknowledgement, never acceptance |
| `registry-declaration/0.1` | Delivery | a party's signed operational constants |
| `membership-prelude-request/0.1`, `membership-prelude-reply/0.1` | Membership | the inviter asks for the invitee's member anchor; the answer carries a card at it |
| `membership-invite/0.2` | Membership | the invitation, carrying the VIC |
| `membership-accept/0.2` | Membership | the invitee's signed consent |
| `membership-evidence/0.2` | Membership | relays invite and accept to any member who can admit |
| `access-operation/0.1` | Membership | the admitting operation and [welcome](term:Welcome), sent to the new member |
| `key-delivery/0.1` | Access | epoch keys, welcomes, key requests |
| `removal-notice/0.1` | Access | tells a removed member |
| `message/0.1` | Message | a text message for one contact, deniable |
| `star/0.2` | Trust | lets a contact relate your contacts to theirs, blinded |
| `group-star/0.1` | Trust | your groups, blinded to every contact; your member anchor sealed to the ones you choose |
| `anchor-mapping/0.3` | Trust | links a pair anchor to the community anchor for one addressee |
| `profile/0.1` | Trust | your name, with an optional picture and text, for one contact |
| `continuity-probe/0.1`, `continuity-mapping/0.1` | Trust | detect a re-encounter and chain it to the existing relationship |
| `introduction-request/0.1`, `introduction-forward/0.1`, `introduction-reply/0.1`, `introduction-ack/0.1`, `introduction-voucher/0.1` | Trust | the five steps of introducing two people through a mutual contact |

<!-- now:welcome -->
The library sends its own `x-membership-welcome/0.1` in place of `access-operation/0.1`, and the new member fetches the log ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).
<!-- /now:welcome -->
<!-- now:access-task-types -->
The library carries the schemas of `key-delivery/0.1` and `removal-notice/0.1` but sends and receives neither: key distribution and `member.remove` are not built ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).
<!-- /now:access-task-types -->

The full register, by layer, with schemas: [Trust Tasks](/reference/trust-tasks/).

Every specification that registers types targets the Trust Tasks
framework 0.6.0 and declares each type in the framework's vocabulary.

Specs: [Delivery Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/delivery-contract.md) ·
[Membership Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md)

## Groups

A group is a shared place: a document that its members hold together,
replicated on each of their devices and encrypted end to end, so that
only members can read it. Inside it they collaborate and share state
with the tools an application brings: a map, a calendar, a task
board, whatever the app puts there. The protocol does not care what
the data is; it cares who may read and change it.

A group gives itself its own rules. Who may invite, who may admit,
who may remove, whether a newcomer needs vouches: the group states
these as data, and every member's device enforces them. There are no
admins. A sole founder in charge is only the simplest rule, and it
can be changed like any other.

Membership is a fact in the group's state, and a member's devices hold
the current key. No membership certificate is needed; a credential
for showing membership to outsiders is an open item. Being removed,
leaving, or losing a device starts a new [key epoch](term:Epoch), so what is written
afterwards stays unreadable to whoever lost access. What they already read, they keep.

Behind this stands the **authority log**: a causally linked graph of
individually signed [operations](term:Operation), starting from a founding operation
whose digest is the group's identity. The group's state is a
deterministic reading of that log. Changes made at the same
time are merged: two removals both take effect, even when two members
remove each other. Only a change of the rules made at the same time as
a removal stops the group, visibly, until a member writes a rule change
that builds on both.

Joining takes five steps. In the prelude, the inviter asks over a
relationship the two already hold; the invitee's app derives its
anchor for the group and hands it to the inviter. The inviter sends an
invitation naming that anchor, with no keys in it. The invitee signs
an acceptance bound to the invitation. A member who may admit writes
the admission into the log, enclosing invitation and acceptance as
proof of consent. A welcome sealed to the newcomer carries the
current keys. If the group requires vouches, written `vouch(n)`, the
newcomer needs n members who vouch for this one admission; a vouch
never stands for a later one.

This flow is described in the frozen Access Layer and Membership Tasks texts. <!-- now:groups:long -->The library runs stage 1 of the group log: founding, admission by invitation and acceptance, and leaving, with the log exchanged along the invitation edges. Removal (`member.remove`), rule changes, epoch transitions, device cards and the conflict rules for removal and rule changes are not built ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).<!-- /now:groups -->

Specs: [Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md) ·
[Membership Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md)

## Delivery and replication: the ports

RLTP names no transport and no data store. It states two contracts,
delivery and replication, and any substrate that keeps a contract
can carry the protocol: a relay, a mesh, a cloud store, a messaging
mediator, each behind an adapter. Everything that crosses a substrate
is sealed, so an operator sees delivery metadata and never content.

Delivery moves one document to one addressee and is done on arrival:
a credential, an invitation, an acknowledgement. Replication keeps a
group's document identical on every member's device for the group's
lifetime. A letter and a shared table, each with its own contract.

**Delivery.** Eventually, at least once, never silently lost:
delivery time is unbounded unless a task type bounds the age of its
own documents, as a message does; duplicates and lost receipts are
the normal case, every effect is idempotent. The envelope is sealed end
to end; a carrier holds queues and reads nothing. The sender sees
`accepted`, `delivered` or `failed`, never a success that was not
one. The sender keeps a document, across a lock and a restart, until a
service durably accepts it or the sender gives it up under its
delivery policy, and a locked device sends nothing. An acknowledgement means arrival only. Whether the recipient agrees
is said by a document they issue themselves: the counter-credential
in an encounter, the signed acceptance of an invitation. Each relationship registers under its own
principal, so a relay holding six of your relationships holds six
strangers.

**Replication.** Every entry is individually signed and causally
linked, so a replica judges it on its own, by whatever road it came:
sync, import, recovery. Convergence is promised, readability never;
the port checks signatures and causality and never touches content
keys.
Evidence always flows, effect is gated: a forked group learns it on
every device. The contract condenses this into five doors and
maps p2panda, Keyhive, SECSYNC, NextGraph and Automerge against them.

**Today.** One delivery adapter is specified, for the Verifiable
Trust Infrastructure mediator, over TSP 1.0. Each side of a
relationship sends and collects under one identity per relationship
and mediator. Every sealed envelope travels as the payload of a Trust
Task document of the type `sealed-envelope/0.1`, in the envelope of the
Trust Tasks registry's TSP binding, so a Trust Task consumer that does
not know RLTP can read its type, refuse it or say what it expects next,
without opening the seal; the adapter reads such an answer and applies
it to the document it answers. A document the counterpart says it holds
is no longer given up after three days. The message is signed end to
end and travels to the mediator inside a routed layer. Each side learns
the other's identity and the mediator from a delivery hint in the card
of the encounter that started the relationship. A relationship in which
one of this side's own documents goes unacknowledged for three days, or
whose mediator refuses the routed form with a refusal the binding can
verify, switches to a fallback: the message alone, on the same session.
DIDComm appears only as that
mediator's mediation and pickup protocols, not as a form for RLTP
documents. No replication adapter is specified.

Specs: [Delivery Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/delivery-contract.md) ·
[Replication Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/replication-contract.md) ·
[VTI mediator adapter](https://github.com/real-life-org/trust-protocol/blob/main/spec/adapter-vti-mediator.md)

## What is deliberately different

- **Groups are protocol objects.** Membership is a fact in replicated
  group state and the holding of a key, not a certificate in a wallet.
- **Rooms and invitations, not checkpoints.** The host consults their
  own graph and invites; nobody presents a credential at a door.
- **There are no admins.** [Privileged operations](term:PrivilegedOperation) are gated by a rule
  the group states as data.
- **Revocation is an epoch.** A removal carries its key transition
  atomically; nothing waits for an expiry date.
- **Relationships never converge into a person.** Every relationship
  has its own anchor and, toward every carrier, its own principal.

What the library builds of groups is under [Groups](#groups) above.

More: [README of the specification repository](https://github.com/real-life-org/trust-protocol#what-is-different-about-it)

## Next

The [Encounter primer](/understand/encounter/) explains the first layer in
detail. The [specifications](/get-started/read-the-spec/) follow in
reading order.
