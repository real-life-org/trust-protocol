---
title: Encounter
description: How two people record that they met. The card, the challenge, the connected and offline paths, the credential each side holds, and what nobody else can read from it.
specs: [encounter-layer, trust-layer]
---

<!-- spec-box -->
:::note[Design and status]
This page describes the frozen specification texts. What the library builds of them:

- [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md): built; its ceremony is superseded in the app
- [Trust Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md): built, with the gaps listed

Details, part by part: [Specifications](/reference/specifications/) and the status block at the top of each document.
:::
<!-- /spec-box -->

## What an encounter records

Two people stand together. One shows a code, the other scans it,
and each presses a button that says "I verify this person". Each
press produces a [credential](term:EncounterCredential) that the other person keeps. That is an
encounter in RLTP.

The credential proves four things and nothing more:

| It proves | Because |
|---|---|
| The issuer held their key at that moment | the credential is signed with it |
| The two codes were exchanged within one act | the credential binds the other side's fresh [challenge](term:Challenge) |
| A human decided | nothing is issued without the press |
| The fact survives the moment | the credential is immutable and stays with its holder |

It does not prove that the two were in the same room, that their
names are real, or that either trusts the other. Trust is a separate
act, described on its own page: [Trust](/understand/trust/).

Spec: [Encounter Layer §3](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#3-what-an-encounter-establishes)

## The card

What travels over the code is a **[contact card](term:ContactCard)**: the [anchor](term:Anchor) the
person uses for this encounter, an encryption key so that the other
side can seal messages to them, a one-time challenge, and optionally
a name and delivery hints. The card is signed with the anchor. It is a
self-description, not a credential: it says how to identify and reach
someone, not that anyone vouches for them.

The name on a card is self-declared. The receiver binds their own
local name to the anchor, the way a phone book entry is the owner's
word, not the contact's.

There are two kinds. The **displayed card** is the one shown as a
code; it is addressed to nobody, anyone may scan it. The **sent card**
is the one the scanner creates in answer. It carries two fields more:
whom it is for, and which displayed challenge it answers. Both fields
exist so that a card cannot be redirected to a third person or
replayed into another encounter.

Spec: [Encounter Layer §6](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#6-the-contact-card)

## The challenge

A **challenge** is a fresh random value on the card. It turns "I
know your anchor" into "I saw your code in this exchange": the
credential one side issues binds the challenge the other side showed,
and nobody who did not see that value can issue a credential for this
encounter.

Three rules keep it that way. Each person generates the challenge
that protects them. A challenge is used once. And it expires within
minutes.

Spec: [Encounter Layer §5.3](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#53-challenges)

## The ceremony

The Encounter Layer's [ceremony](term:Ceremony) needs one scan on the
connected path and two offline. <!-- now:encounter-ceremony:long -->`encounter-scan`, the ceremony of the Encounter Layer, is superseded: the Web of Trust app connects people with `shared-connect` instead ([web-of-trust#555](https://github.com/real-life-org/web-of-trust/pull/555), [`apps/wot-v3/src/adapters/rltp/index.ts`](https://github.com/real-life-org/web-of-trust/blob/af18d3df0e02b1b924df9670076c63b6195f2857/apps/wot-v3/src/adapters/rltp/index.ts#L60-L65)). It is defined in [`interop/ceremonies/`](https://github.com/real-life-org/trust-protocol/tree/main/interop/ceremonies) with its vector and implemented as holder acts in the library; no specification text describes it yet ([status](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)).<!-- /now:encounter-ceremony -->

The frozen `encounter-scan` ceremony proceeds as follows:

1. B shows a card with challenge *c<sub>B</sub>*.
2. A scans it, creates a sent card with a fresh challenge
   *c<sub>A</sub>*, addressed to B and answering *c<sub>B</sub>*.
3. A confirms the person and issues a credential that binds
   *c<sub>B</sub>*. Card and credential go to B.
4. B checks that *c<sub>B</sub>* is still open, records the encounter,
   and may confirm in turn, issuing a credential that binds
   *c<sub>A</sub>*. The credential is dated to the exchange; when it
   arrives does not matter.

Step 3 reaches B in one of two ways, and the device may switch
between them at any moment. With a network, card and credential travel
as a sealed [bundle](term:Bundle) through the delivery service. Without one, A shows
the sent card as a code and B scans it; the credential follows
whenever a network next carries it. Neither way needs a third party,
and nothing about the encounter is decided by when a message arrives.

A credential issued before the press, or without the other side's
challenge, does not exist. The [record](term:EnactmentRecord) on each device precedes the
credential, so a crash between the two leaves nothing half-written.

Spec: [Encounter Layer §5](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#5-ceremonies-and-enactments)

## One-sided is a result

The credentials of one encounter form an **[edge](term:Edge)** between the two
anchors. If only A confirmed, the edge is one-sided: A says they
verified B, B has said nothing. That is a legitimate outcome, not a
failure. The edge becomes mutual when
each side holds the other's credential. Mutuality is held, never
inferred: a card addressed to you suggests verification, only the
credential proves it.

Spec: [Encounter Layer §4](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#4-anchors-credentials-edges)

## Fresh anchors, and what outsiders see

Every encounter is performed under a **fresh [pair anchor](term:PairAnchor)**, an
identifier created for this one act. The credential names that
anchor, not the person. Anyone can verify that a credential is
properly signed, and anyone holding both credentials of an encounter
can verify that they fit together. What that shows is that two
anchors mutually assert an encounter, consistently. It does not show
that a meeting took place, and it does not show who the two are
unless one of the holders discloses the link.

Meeting the same person again creates a new pair anchor. After the
ceremony, a [continuity probe](term:ContinuityProbe) over the fresh channel lets the two
devices find out that they already share a relationship; only a
counterpart that holds the earlier one can answer it. In the Trust Layer
text, a match marks a possible earlier relationship. The record side
chooses among the matches and chains when it issues its mapping. The other
side chains when it verifies that mapping. The chain is visible to its two
holders alone. <!-- now:continuity -->In the library, two encounters of the same two people become one relationship without a chooser: a side whose counterpart's probe names a tuple it holds hands over a continuity mapping (`continuity-mapping/0.2`) over the two tuples, and a side joins two tuples into one relationship once it has verified the counterpart's mapping over them. The two sides may join at different times; a message is taken on any tuple of the relationship meanwhile. The chaining of §6a.4 (one chooser, `continuity-mapping/0.1`) is not run. Details: the header of [`lib/src/trust/recognition.ts`](https://github.com/real-life-org/trust-protocol/blob/main/lib/src/trust/recognition.ts).<!-- /now:continuity -->

Spec: [Encounter Layer §8](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#8-what-a-third-party-can-verify) ·
[Trust Layer §6a](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md#6a-continuity-normative-the-other-half-of-encounter-44)

## What the credential is

A **DTG Relationship Credential**: a verifiable credential in the
form of the ToIP Decentralized Trust Graph work, issued to the person
it is about, who holds it and shows it to whom they choose. The
issuer keeps a copy, may show it too, and cannot alter, revoke, or
condition it afterwards;
whether the recipient agrees is said only by a credential they issue
themselves. Its size is bounded by the issuer: at most 2048 bytes in canonical form, so no transport ever has to refuse one.

Spec: [Encounter Layer §7](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md#7-the-encounter-credential) ·
all credentials of the protocol: [Credentials](/reference/credentials/)

## Try it

The [ceremony simulator](/simulator/index.html) runs one encounter
between two devices in your browser, with both paths and the
one-sided case. The other simulators are listed under
[Try it](/get-started/try-it/).
