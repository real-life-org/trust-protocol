---
title: Implement
description: The library on npm, the test vectors, and the conformance runner.
specs: [encounter-layer, identity-layer, trust-layer, delivery-contract, adapter-vti-mediator]
library: true
---

## The library

```sh
npm i @real-life/trust-protocol
```

[`@real-life/trust-protocol`](https://www.npmjs.com/package/@real-life/trust-protocol)
is the executable form of the specifications, published with provenance;
where it and a specification text disagree, the library holds (see
[`spec/status.json`](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json)). It
has no runtime dependencies and uses WebCrypto only (Ed25519, X25519, HKDF,
AES-256-GCM). It has no DOM, no storage and no network: the library computes
and verifies, the app stores the state and carries the envelopes. Node 20 is
the minimum; which runtimes are tested is in the
[library README](https://github.com/real-life-org/trust-protocol/blob/main/lib/README.md#runtime).

## One device, one holder

`createHolder` is one person's device. The app passes a store and a
`KeyProvider` (in the example below `seedKeys`, which derives the keys from
the person's root seed); the holder keeps its state behind the human acts.

One person has one identity. A second device or a second app of the same
person cannot yet hold it: two stores over one root seed hold two states
that never reconcile, so an app never gives the same root seed to a second
store, at the same time or later. Closing a holder and opening a new one over
the same store and seed is the normal reopening.
The library does not synchronize holder state between devices or apps. An
app without access to the person's identity creates its own, and the contacts
made under it stay with it. The identity model is planned to change, with
a main device, linked devices and generated keys
([direction note](https://github.com/real-life-org/trust-protocol/blob/main/spec/direction/identity.md)). <!-- now:direction-identity:long -->The library's holder has neither linked devices, generated personal keys nor guardians, and the person's own identity has no identifier with a log. Experimental: a holder built with `login` keeps one identifier with a log for each service the person logs into, under keys derived from the root ([D8](https://github.com/real-life-org/trust-protocol/blob/main/lib/DEVIATIONS.md)), and no act changes the key of such an identifier.<!-- /now:direction-identity -->

One experimental act concerns a second device, and no application should
build on it yet: `takeOwn` hands a holder the signed records another holder
over the same root seed keeps of its acts, and the envelopes it sent. The
holder keeps what stands by itself in its stock and derives the rest anew
each time it is asked. A message another device sent has no outbox item in
this holder: the holder transports nothing of it and gives nothing up, and
`pendingTransport` never names it. The stock binds the message to one act of
an admitted device where the admission, the record of the act and the
envelope are in the stock and the channel is one this holder holds for the
contact. Once the stock holds an admission, the holder judges an
acknowledgement of a document it has no outbox item of against the channel
it arrived on and keeps it as a fact; before that, such an acknowledgement is
refused. The fact is what the acknowledgement was judged on and nothing else
(`{ ref, threadId, rkid, issuer, keyAgreement, at }`); the acknowledgement
document is not kept. `ACK_LIMITS` (`{ waiting, perDocument, waitMs }`) counts
per own receive key id, so what one counterpart acknowledges takes no room of
another's. Three limits are stated: an acknowledgement that arrives before the
stock holds an admission is refused; one that arrives when its channel is gone
is refused, while one that came before stays a fact; and a document this
holder sent itself is acknowledged through its own outbox item. The records
are of the profile `x-own-log` in its version 0.1 or 0.2, which says the same
in another encoding; the stock holds both, and two records that say the same
are one statement. What a holder of 0.50.0 kept unchecked (a record of 0.2) is
read by the next `takeOwn`, and counts from the time it was checked. `ownSent`
shows what the stock says: one row per act of a device, whether it is bound
and whether the counterpart acknowledged it, with the records under it. The
event `own.assignment` says what a commit changed for one act, also where only
the outbox changed (a delivery, a retention). The stock is part of the state
from codec 13 on, and codec 14 holds records of both versions. The library still
exchanges nothing between the two holders: the app carries the records.

Every state from codec 16 on carries the phase of recognition. In the phase
`active` the holder keeps the recognition register: two encounters of the
same two people become one contact on both sides. A state written by 0.51.0
is read through the migrations in the phase `pending`, without a register.
Each `resume` tries the start of the register; where it cannot be made, the
resume succeeds all the same and the next one tries again. The app does
nothing for it.

```ts
import { createHolder, seedKeys } from '@real-life/trust-protocol'
import { InMemoryStore } from '@real-life/trust-protocol/testing'

const rootSeed = crypto.getRandomValues(new Uint8Array(32))
const holder = await createHolder({ store: new InMemoryStore(), keys: seedKeys(rootSeed) })

// a human act: the person shows their contact card
const shown = await holder.show({ when: Date.now(), actId: crypto.randomUUID() })
if (shown.ok) {
  // shown.events: what to display; shown.outbound: the envelopes to deliver
}
```

Every act returns the envelopes to deliver and the events to display, or a
closed error code. The app delivers each envelope and passes every arriving
one to `receive`. Acts, receives, ticks and resumes name `nextDueAt`, the earliest
time something is due; the app keeps one timer at the earliest of them, and
when it fires calls `tick` and then `resume`, delivers what `resume` returns
and sets the timer anew. A `tick` can fail, and the library sets no timer of its
own: the app catches its error apart from the `resume`, calls `resume` all the
same, delivers what it returns and sets the timer to the time it names. An app
that lets the error end the round reaches neither, and nothing wakes it again.
Where the `resume` fails too, no time is named: the app tries again after a
pause of its own.
Where a `tick` or a `resume` leaves work for the next
one, it names the present as `nextDueAt`, and the app calls it again at once. A
transport that must survive a lock or the end
of the process resumes the holder first, then takes what it sends from
`pendingTransport`, which names every document the holder still keeps for
transport, and starts each send inside `handOver(entry, when, start)`, so
the holder's check and the start of the send are one step (the VTI
mediator adapter does this in `reconcile(view, holder, now)`;
`mayHandOver` is the check alone and authorizes nothing afterwards). At
the lock it awaits `close`, which returns once the holder's running
operation has finished; only then does the next opening, a new holder over
the same store, begin. The VTI mediator adapter keeps the relationship's
send state in its `ackState()` (the sending mode and the open routed
deposits); the app persists it with the ack state,
restores it into the adapter of the next opening, and hands that adapter
the answers for earlier deposits through `answered(digest, now)` before its
next `advance`. It carries every sealed envelope as a
`sealed-envelope/0.1` document in the Trust Tasks TSP binding and applies
a counterpart's `trust-task-error` and `trust-task-next-step` answers
itself; its report `accepted` with `held: true` goes to the holder like
any other. A transport that reports many documents at once hands the
reports to `reportBatch(reports, when)`: one commit for all, at most 256,
and the answer says how many were taken. The adapter of a relationship needs the counterpart's
identity at the mediator: the app draws the relationship's carrier
nonce, opens its carrier context from the key provider
(`keys.carrierContext(N, C)`), builds the adapter and its own delivery hint
from that one context, and passes nonce and hint to `show` or `scan`
(`carrier: {nonce, deliveryHints}`); the contact's relationships then
name the counterpart's hints and the own nonce
(`counterpartDeliveryHints`, `carrierNonce`) (see the
[library README](https://github.com/real-life-org/trust-protocol/blob/main/lib/README.md)). An app that does not know whether a human act
committed (a crash, a lock) asks `replay(actId, when)`, which answers the
act's journaled result or `unknown-act` and never runs the act again.
`InMemoryStore` is for tests;
an app brings its own store, which passes the `storeContract` suite. The
holder decodes the stored state once per version token, so a store never
reuses a token.

The name a contact is shown under ranks the person's own local name for it
(`rename`, kept on this device's holder and never sent), then the name of
the contact's verified profile, then an unverified name from the ceremony
card or from the introduction (for an introduced contact the introducer's
name for it, not the contact's own words), a stand-in until its profile
arrives. `petnameOf` is the rule a name must meet,
so an app checks its input field the same way. Another app's party, which
opens no contact, is named with `sharedConnectRename`.

The holder also runs the shared connection ceremony across apps
(`interop/ceremonies/shared-connect.ceremony.json`): `sharedConnectShow`
gives the trigger link to display, `sharedConnectPropose` reads one, and
every document the carrier delivers for it goes to `sharedConnectReceive`
with its TSP sender; the inviter confirms the proposal as a prompt. Without
a carrier the two codes carry each side's card; an app may show the
same invitation without the card (`sharedConnect.compactLink`, about a third
shorter, for cameras that do not read a dense code) while its connection for
the invitation holds, and the card then travels in the issue step. `sharedConnectBack` gives
the responder's proposal as a code to show back, and the responder's contact
opens with it, from the card in the link it scanned. Once the inviter's
acceptance has arrived, a new `sharedConnectBack` is refused (the act
repeated under its `actId` returns the earlier code), and the contact comes
from the card in the inviter's issue step, or from the card in the link
where that issue carries none. `sharedConnectReadBack`
takes that code on the inviter's side and opens the confirmation; the
inviter's contact opens when the person accepts. The documents follow when
a carrier is there. Where
both sides are holders of this library the ceremony opens an ordinary
contact, carried like one of an encounter when both acts were given a
carrier offer; a counterpart of another app leaves its credential with the
holder (`sharedConnect()` view, which also names how a counterpart ended an
enactment with an error). An enactment met when this side read or showed
the code in one place and the counterpart does not state a link; a contact
met when any of its relationships came from an encounter, an introduction or
an enactment that met. Trust goes only to a contact that met. A transport
adapter asks `sharedConnectCarriage.CarriageGate` before it acts on a frame:
who sent it, and whether it is taken (the enactment's one counterpart at any
time, anyone else only while the link lives). The holder proposes in
`vrc/relationships/propose` 0.1. It reads and answers a proposal in 0.1 or
0.2, each in its own version; in 0.2 a decline is the response
`accept: false`. A counterpart that reads only 0.1 cannot answer a 0.2
proposal. When a carrier delivers a second, different proposal for a code
already used while the link lives, the inviter answers it with a decline, so
its sender does not wait for the link to expire; the answer is marked, and
the view's `decline.spent` lets the app say that the code was used rather
than name a person who declined. A back-code read after the enactment ended
gets no answer.

The entry point `@real-life/trust-protocol/did-log` (experimental) writes
and verifies the log of a login identifier in the did:webvh format, signed
through a signing function the app passes; the
[library README](https://github.com/real-life-org/trust-protocol/blob/main/lib/README.md#a-didwebvh-format-log-experimental)
describes it. The entry point `@real-life/trust-protocol/login`
(experimental) holds building blocks of the login with such an identifier:
an EdDSA-only compact JWS, the check of a service's log, the keys of
the identifier toward one service, the reading of a login link and of a
service's signed request, and a transport that keeps a size and a time
limit around the platform's `fetch`. A holder built with `login` opens a
request a service shows (`login.open`), confirms it with an identifier of
the person's own for that service (`login.confirm`) or declines it
(`login.cancel`). The entry point
`@real-life/trust-protocol/login-service` (experimental) holds building
blocks of the service's side (writing the signed request, checking the
answer's token, reading name and picture by the rule the wallet gives
them by), the verifier, which keeps one copy of each person's
identifier log in a store the service supplies and admits a login in one
step, the service's own did:webvh log, kept in the same store and
continued there by a key change or the deactivation, and the attempts
of a service: a signed request behind a link, served to the wallet while
its attempt is open, the wallet's answer, which ends the attempt where
the verifier admits the login, and the handing of that login to the
browser that began the attempt, once. The wallet side and the service
side of the library run against each other in its tests; the HTTP
server, the browser's cookies and the session are the service's own.

The [library README](https://github.com/real-life-org/trust-protocol/blob/main/lib/README.md)
lists every act, every export and entry point, and for each module the
sections of the specifications it implements.

## The test vectors

[`vectors/`](https://github.com/real-life-org/trust-protocol/blob/main/vectors/index.md)
holds deterministic test vectors for every layer, each listed with what it
covers. An implementation must reproduce them byte for byte; every negative
must fail at its declared stage.

## The conformance runner

```sh
git clone https://github.com/real-life-org/trust-protocol
cd trust-protocol
node conformance/runner.mjs
```

The runner recomputes every cryptographic claim of the shipped vectors from
their documented inputs, validates every schema claim against the shipped
schemas, and checks that every negative fails at its declared stage. It needs
no install.

After `npm ci`, `npm run validate` runs the publication checks: schemas
compile, vectors recompute, the must-fail fixtures fail, and the references
from the documentation into the specifications resolve.
