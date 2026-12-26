---
title: Trust
description: What turns encounters into a network. What you reveal when you trust someone, the blinded star, being introduced, meeting again, vouching inside a group, and what nobody else can read.
specs: [trust-layer, encounter-layer, identity-layer, access-layer, personhood-predicates]
---

<!-- spec-box -->
:::note[Design and status]
This page describes the frozen specification texts. What the library builds of them:

<details>
<summary>The 5 specifications this page rests on</summary>

- [Trust Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md): built, with the gaps listed
- [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md): built; its ceremony is superseded in the app
- [Identity Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/identity-layer.md): partly built; direction changed
- [Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md): mostly not built; the stage-1 group log is built
- [Personhood Predicates](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md): not verified

</details>

Details, part by part: [Specifications](/reference/specifications/) and the status block at the top of each document.
:::
<!-- /spec-box -->

## Trust is a second step

Verifying someone means this: you met them, and this key is
theirs. That is all an encounter records, and it is why you
can do it with anyone, without risk. Every encounter runs under a
fresh [pairwise anchor](term:PairAnchor), so verifying a stranger gives them nothing of
you beyond this one meeting.

Trust is a second, deliberate act. It follows only if you want it to,
and only toward people you actually trust. It is not a document you
could show to a third party; it is you sharing something about
yourself explicitly with this one person. This page is about that act
and what grows from it.

Spec: [Encounter Layer §3](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#3-what-an-encounter-establishes)

## Trusting means showing who you are

Besides the pair anchors of each relationship, every person has one
anchor that is theirs across relationships: **the [anchor](term:CommunityAnchor) of their own
personal community**. Nothing links it to any pair anchor, unless the
holder says so.

Trusting a contact is saying so, to that one contact: an **[anchor
mapping](term:AnchorMapping)** that states "the person you met under this pair anchor and
the holder of this personal community are the same". It is built so
that only the addressee can check it; the proof is a shared secret
between the two, not a signature. Whoever issues an anchor decides,
per recipient, who gets to see it. Nobody may pass it on in your
name.

From then on your contact recognizes you: wherever the anchor of your
personal community turns up for them again, in another relationship
or in a group where you lifted the pseudonym for them, their app
knows it is you, and two entries become one person on their device.

Two things they cannot do. They cannot prove the link to anyone else;
the mapping verifies for them alone, and they could have forged it
themselves. And they cannot take that anchor into a group or a [star](term:Star)
as a plain value; it never appears in the open.

Withdrawing trust works forward. You stop sending, and when you renew
your anchor, the contacts you still trust follow while the anchor the
others hold goes stale. What someone has already seen, they keep.

Each generation of your anchor commits to the next, so someone who
copies your key cannot take your contacts along to a key of their own:
where a contact holds that commitment, the copier's successor is
discarded, and under a commitment of its own the copier stays a
separate entry.

Spec: [Trust Layer §6](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#6-anchor-mapping-normative) ·
[§6.5](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#65-anchor-rotation2-and-the-rotation-of-the-community-anchor) ·
[Identity Layer §5.4](https://github.com/real-life-org/trust-protocol/blob/main/spec/identity-layer.md#54-the-community-anchors-generations)

## The blinded star

A **star** is what one person sends to one contact to let them relate
the two contact sets. It lists the people who trusted the sender,
but not as anchors: each entry is the anchor of the person's personal
community run through a keyed hash, with a key that holds for this sender, this
recipient and this delivery only.

The recipient can do exactly one thing with it: test the anchors
they already hold. A hit means you both hold this person's anchor,
which they give only to people they trust.
An anchor they do not hold reveals nothing, and no new anchor ever
reaches them through a star. A star is deliberately unsigned, so it
proves nothing about the sender's relationships to anyone; it is a
test instrument, not evidence.

Random values stand among the entries and fill the list up to the next
multiple of 256. To the contact they look like people they do not
know, and whoever carries the message sees only its length, so neither can count your
contacts by it. What stays visible is the step: that somebody has more than 256
contacts. The moment of sending is not hidden either, for a star goes to
all contacts at about the same time.

That is also what it is for. When a verifier asks how many people
stand behind someone, the useful answer is not "forty" but "forty,
three of whom you know". The star is how the three are found without
anyone handing over a list.

The star has a sibling for groups. Each group you are in, unless you
switch it off, travels to every contact as a blinded value too, so a contact who is in the same
group gets a hit: we know each other from somewhere. Who you are in
that group stays sealed, and opens only for the contacts you trust,
or for one you choose per group.

Spec: [Trust Layer §5](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#5-the-star-normative) ·
[§7](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#7-relational-counts-normative-principle-artifact-unwritten)

## What you share

You share several things with a contact, and each is its own
**[trust class](term:TrustClass)** with its own default. Every contact gets your star
and your groups, blinded, from the start, before you trust them. The
people you trust also get your anchor mapping, who you are in the
groups you share, and your
**[profile](term:Profile)**: your name, and if you like a picture and a short text,
one profile, the same for everyone who gets it. Like the mapping, the
profile can be checked by that contact alone and is never signed.
Next to your anchor it links nothing more; given without the
mapping, the same profile links the relationships that receive it.

Trusting someone means your mapping is on for them; who you are in
your shared groups and your profile follow it, and whoever wants to
sets each class on its own, per person, and the group ones per group.
Whom you give your mapping to, everyone who holds your anchor sees
through the stars; that is what the star is for. Everything else you switch on or off is seen only by the
contact it concerns. What a contact has already seen, they keep.

Spec: [Trust Layer §2a](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#2a-trust-classes-normative) ·
[§6b](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#6b-profile1-normative)

## Meeting through someone you both know

There are two ways to gain a contact: meet them, or be introduced by
someone who knows you both. An **[introduction](term:Introduction)** is five messages
through the mediator: the request with a fresh [card](term:ContactCard), the forward, the
reply with the target's fresh card, the acknowledgement, and a voucher
to each side. The mediator passes on fresh cards, never the anchors
of an existing relationship; the two new pair anchors are issued by
their owners for the new relationship. The target decides on their
own device, and a no looks the same to the requester as no answer.

A relationship from an introduction carries that origin with it. The
first real encounter upgrades it, and nothing downgrades it. The
limit is stated plainly: a mediator could play one side itself.
That is why an introduced relationship is the weaker one until the two
have met.

Spec: [Trust Layer §8](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#8-the-introduction-act)

## Meeting again

Most relationships are one scan: you meet, you verify each other, and
from then on you are in each other's contacts. A second scan happens
when two people forgot that they already are, or when two who were
introduced meet in person for the first time.

Either way the devices sort it out. Every encounter runs under a fresh
pairwise anchor, so on the wire the second scan looks like a stranger;
right after it, the two devices run a **[continuity probe](term:ContinuityProbe)**, a short
list of blinded values that only a counterpart holding the earlier
relationship can match. In the Trust Layer text, a match marks a possible
earlier relationship. The record side chooses among the matches and chains
when it issues its mapping. The other side chains when it verifies that
mapping, and an introduced relationship becomes a met one. No match means
a new contact,
honestly, which is also what a contact who lost their data becomes. <!-- now:continuity -->In the library, two encounters of the same two people become one relationship without a chooser: a side whose counterpart's probe names a tuple it holds hands over a continuity mapping (`continuity-mapping/0.2`) over the two tuples, and a side joins two tuples into one relationship once it has verified the counterpart's mapping over them. The two sides may join at different times; a message is taken on any tuple of the relationship meanwhile. The chaining of §6a.4 (one chooser, `continuity-mapping/0.1`) is not run. Details: the header of [`lib/src/trust/recognition.ts`](https://github.com/real-life-org/trust-protocol/blob/main/lib/src/trust/recognition.ts).<!-- /now:continuity -->

Spec: [Trust Layer §6a](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#6a-continuity-normative-the-other-half-of-encounter-44) ·
[Encounter Layer §4.4](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#44-the-enacting-anchor-fresh-always-normative)

## Vouching inside a group

In the Access Layer text, a group can require that a newcomer is vouched
for; <!-- now:vouch-threshold -->the library founds groups with `vouchThreshold` set to 1. The inviter counts toward that threshold, so admission needs no separate vouch credential. The library does not change the rule afterwards.<!-- /now:vouch-threshold --> A **[vouch](term:Vouch)** is a
member's signed statement for exactly one admission of exactly one
person, made inside the group where other members can check it. It
names how the voucher knows the person, met or introduced, as their
own word, not as a verified fact. A vouch never stands for a later
admission, and an [encounter credential](term:EncounterCredential) is not a vouch: its anchors are
fresh pair anchors that no group rule can name.

Spec: [Access Layer §5.3](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md#53-admission-and-removal)

## What nobody else can read

There is no graph anywhere. No directory, no crawl, no server that
holds the relationships. A third party who collects leaked
credentials learns that two anchors it cannot attribute assert an
encounter. Mappings, continuity, vouchers of an introduction: a third
party cannot even verify them, let alone attribute them.

And trust does not travel. If you trust someone and they trust a
third, the protocol computes nothing from it. There is no trust depth
and no transitive score, on purpose. A verifier learns about a
person's relationships only because that person shows them, and only
as far as the verifier already knows the people involved.

A transferable statement of trust, something you could present about
a third person, does not exist in this version. Whether and in what
form it should is an open question, discussed with the people who
build the credential formats this protocol uses.

Spec: [Personhood Predicates §1.1](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md#11-the-two-structural-facts) ·
[§6](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md#6-what-no-predicate-establishes) ·
[Encounter Layer §8](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#8-what-a-third-party-can-verify)
