# binding — the VTI mediator wire (dev only)

The concrete `MediatorWire` of the VTI mediator adapter
(`spec/adapter-vti-mediator.md`, profile 0.30, §3a, §7) over
`@openvtc/vti-didcomm-js` 0.13.0 and `@openvtc/vti-tsp-js` 0.4.0, TSP 1.0.
It is never a dependency of the zero-dependency library: the library's
adapter (`lib/src/adapters/vti-mediator.ts`) takes any wire that keeps the
`MediatorWire` contract, and this one is the measured one.

## What it does

- `createVtiWire({ connection, peerDid, log?, depositMode?, transport? })`
  takes the connection side of the relationship's carrier context
  (`keys.carrierContext(N, C).connection`: the connection DID and `C`), never
  the root. The OpenVTC packages take raw key bytes, so the wire asks the
  library's software key binding for that one connection's seed
  (`connectionSeed`, released only by `seedKeys(seed, { exportConnectionSeed: true })`);
  a provider that keeps its keys fails the wire here. The adapter opens
  from the same context (`MediatorCarrierAdapter.open(context, wire)`) and
  refuses a wire of another connection DID (`connectionDid` is read-only).
  The opt-in holds for the whole provider: whoever holds it can open an
  exporting context for any (N, C) it knows, so a host passes the wire the
  `connection` only. The release works within one copy of the library; a
  second copy loaded beside it refuses the first one's connections. The wire authenticates under
  the connection DID (ATM) and holds one session per
  relationship and side. `peerDid` is the counterpart's connection DID,
  the `id` without `#tsp` of its delivery hint (RLTP-VTI-1240); the wire
  refuses to be built without it, or with this side's own (1235, 1227).
- `deposit(token, bytes, mode)` packs the payload the adapter hands over —
  the binding envelope around the carried `sealed-envelope/0.1` document
  (RLTP-VTI-3150) — anew for every attempt (7110):
  - **`routed`** (the mode of every relationship from the start): an inner
    TSP 1.0 `direct` message connection DID → peer's connection DID
    (HPKE-Base to its key, signed by the connection DID) inside an outer
    `packRouted` message connection DID → `C`, route [peer's connection
    DID], sealed to the key `C` names first under `keyAgreement` as
    resolved at the last authentication (7120);
  - **`direct`** (the fallback after the switch of RLTP-VTI-3130): the
    inner message alone, on the same session.
- On receipt it opens a TSP 1.0 `direct` message from the peer's
  connection DID to its own and hands the adapter the payload bytes
  unchanged together with the authenticated sender (M-2, RLTP-VTI-7140);
  the adapter reads the carried document (7160). Control frames
  (`XRFI`/`XRFA`/`XRFD`), padding, `nested`/`routed`, empty `direct`
  frames, frames of another sender or receiver, frames that fail a TSP 1.0
  receiver check and frames of another major version (Rev 3 included)
  never reach the adapter: they are logged with their type and sender VID
  and acknowledged.
- Delete-to-ack stays the adapter's: the session subclass acks a frame
  only when the adapter concludes it (payload digest ↔ mediator queue id),
  in `messages-received` of at most 100 ids each: the mediator from 0.52
  on refuses a longer list whole (reporting
  `w.m.protocol.pickup.messages_received.limit`), and the client is then
  handed every document again.
- A problem report of the mediator on the session is logged; a refusal of
  direct delivery (`e.p.direct_delivery.denied`, mediator 0.45 with local
  direct delivery off) sets `directRefused()` for the wire's life and
  makes every later `direct` deposit fail as `WireError('direct-refused')`
  (RLTP-VTI-3120); `routed` deposits still go.
- `counterpart()` names `peerDid`; `log(line)` takes the adapter's lines;
  `queueEmpty()` is the statement of RLTP-VTI-7150 as far as the wire can
  tell (session open, nothing on its way to the adapter, nothing left at
  the mediator since the socket opened, 1 s without a frame);
  `sentFrames()` gives the frame sizes for the probes.
- A closed socket fails a deposit or an ack as `WireError('unreachable')`
  and reconnects in the background (single-flight, backoff 50 ms to 30 s).
- `RLTP_WIRE_DEPOSIT` (or `cfg.depositMode`): `routed` (default) follows
  the adapter's mode; `direct` forces the fallback for every deposit.

## A local test mediator

`test-mediator/docker-compose.yml` starts the mediator version and the
settings of `mediator.web-of-trust.de` (0.66.0) with Redis, over plain HTTP, bound
to `127.0.0.1:7037`. Probes that open many sessions, or that make sessions
fight for a socket, belong there and not on a shared instance. Its
identity is a `did:peer` generated once (git-ignored, with its secrets):

```sh
cd binding/test-mediator
IMAGE=ghcr.io/affinidi/messaging-mediator:v0.66.0@sha256:6275ece05a24045644fcb4b8d6d363cfd776464eb614dbbb71c139d1cab61d10
mkdir -p setup secrets
docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/setup:/work" -w /work \
  --entrypoint mediator-setup "$IMAGE" \
  --non-interactive --deployment container --protocol tsp \
  --did-method peer --public-url "http://127.0.0.1:7037/mediator/v1" --ssl none \
  --secret-storage file --allow-plaintext-file --database-url "redis://redis:6379/" \
  --admin generate -c conf/mediator.toml > /dev/null   # stdout carries the admin key
cp setup/conf/secrets.json secrets/secrets.json && chmod 600 secrets/secrets.json
{ echo "MEDIATOR_DID=$(sed -n 's/^mediator_did = "did:\/\/\(.*\)"/\1/p' setup/conf/mediator.toml)"
  echo "ADMIN_DID=$(sed -n 's/^admin_did = "did:\/\/\(.*\)"/\1/p' setup/conf/mediator.toml)"
  echo "MEDIATOR_UID=$(id -u)"; echo "MEDIATOR_GID=$(id -g)"; } > .env
docker compose up -d
```

Then, from `binding/`:

```sh
RLTP_LIVE_MEDIATOR=1 MEDIATOR_ALLOW_INSECURE=1 \
  MEDIATOR_DID="$(sed -n 's/^MEDIATOR_DID=//p' test-mediator/.env)" node live-probe.mjs
```

`docker compose down -v` stops it and forgets every account and message.
For a compatibility check against the version before, run the same stack
with `MEDIATOR_IMAGE=ghcr.io/affinidi/messaging-mediator:v0.45.0@sha256:3e53ea634d9a3a26352480ff0b5266b8486489e0e672faa6bd6705549005f538 docker compose up -d`.
Against this mediator `live-probe.mjs` passes and
`live-two-devices-probe.mjs` gives the result measured on the shared
instance, with one difference: without a rate limit in front, the two
devices that share a DID change places faster.

## Tests and probes

- `test/wire-demux.test.mjs` — offline (`npm test`): the real wire, the
  real adapter and the real TSP 1.0 code of `vti-tsp-js` 0.4.0 over a
  mediator double (ATM HTTP, DID resolution and socket through
  `cfg.transport`). Both sending forms byte for byte against
  `vectors/vti-routed-addressing.json`, the payload carried unchanged, the
  frames refused on receipt, problem reports, key rotation and rebinding,
  the switch to `direct`, `queueEmpty()`, acks and the buffer cap.
- `live-probe.mjs` — `RLTP_LIVE_MEDIATOR=1`, `MEDIATOR_DID` required (a
  TSP 1.0 mediator ≥ 0.45): two sides of one relationship exchange a
  carried document both ways (deposit → deliver → conclude) and print
  delivery, frame sizes and times.
- `live-two-devices-probe.mjs` — one address, two devices: two wires over
  the same relationship root and carrier nonce (the same connection DID)
  and one for the peer. A measurement, not a verdict; it prints what
  happens. On 18 December 2026 against the local test mediator (mediator
  0.66.0), three runs, the same each time: the mediator keeps one live
  websocket per DID (`w.websocket.duplicate-channel-refused`,
  `w.websocket.duplicate-channel`); both devices are handed a deposited
  document, each after about 250 ms (mediator 0.45.0: the second up to 5 s
  later); of their two conclusions one
  acknowledgement does not go out within 4 s; a document whose
  acknowledgement went out was not handed to the device that was offline
  within 8 s of its return; one left unconcluded is handed to the other
  after 250 ms; the peer gets the documents of both devices, the second
  deposit after about 5 s of retrying. Two bounds on what this says: a
  conclusion is local, and an acknowledgement that fails stays pending
  without `conclude` or `settle` saying so, so the probe prints whether it
  went out; and "not handed" holds for the seconds the probe watched. Two
  further results are this binding's doing, not the mediator's: the two
  wires reconnect against each other for the whole run (the wire reopens
  its socket as soon as it closes), and the device without the socket
  deposits late and acknowledges late or not at all (the wire does both
  only on its socket). Run it on the local mediator.
- `live-shared-address-probe.mjs` — the same shared connection DID without
  those two habits of the binding, against the local test mediator (mediator
  0.66.0, 18 December 2026, three runs, the same each time): a second session without a socket is
  admitted beside the device that holds it, which keeps its socket and is
  told of no duplicate; over HTTP that session fetches (`/fetch`) the
  document the first collected and has not concluded, and deposits
  (`/inbound`) a document the peer receives. When the first device does
  not reconnect after losing the socket, the second holds the unconcluded
  document about 30 ms after starting, deposits and is handed the peer's
  next document; the mediator reports one `duplicate-channel` to the
  device that yielded and nothing to the one that took over. Of 120
  documents deposited for a recipient that is offline, the recipient is
  handed 49 on return (per-peer limit 50 in the configuration). The
  sender's session is told `e.p.limits.queue.peer` for the rest, later
  than the probe watches for it (seen in a diagnostic run that read the
  wire's log at the end); the binding logs the report and nothing acts on
  it. Mediator 0.45.0 handed the recipient 8.
- `live-device-addresses-probe.mjs` — the counterpart: one carrier nonce,
  so one connection DID, per device, and at the peer one leg per device.
  On 18 December 2026 against the local test mediator (mediator 0.66.0),
  three runs:
  the peer's document on both legs reaches both devices; a device that was
  offline gets its copy when it comes back, although the other concluded
  its own; both devices deposit at the same time and the peer gets both;
  a leg between the two devices carries a document each way; the mediator
  reports no duplicate websocket.
- `live-device-leg-probe.mjs` — what the leg between two devices keeps
  while one of them is off. On 18 December 2026 against the local test
  mediator (mediator 0.66.0; its settings keep a document for 7 days,
  `LIMIT_MESSAGE_EXPIRY_SECONDS`, and let one sender queue 50 for one
  recipient, `LIMIT_QUEUED_SEND_MESSAGES_PER_PEER`, which the stack now
  sets to 100 as production does), two runs, the same each time, and the
  two-run step three times:
  - A document for a device that never opened a session is not kept: the
    mediator answers `e.p.message.tsp.no_endpoint`, and the device is not
    handed it when it opens later. A device has to have opened its
    address once before its sister deposits for it.
  - For a device that opened once and is off, 60 documents were deposited
    one after the other; on its return the device was handed the first 49
    and none of the other 11. **The sender's adapter holds all 60 as
    `accepted`**, also two seconds later. The mediator tells the sender's
    session `e.p.limits.queue.peer` (10 times in a diagnostic run that
    read the wire's log at the end, after the probe's two seconds); the
    binding logs it, and it names no deposit, so it reaches no
    submission.
  - On its return the device is handed all 49 at its first opening, and
    nothing at the next. Mediator 0.45.0 handed 8 per opening (8, 8, 8, 8,
    8, 8, 1), because this binding collects what live delivery pushes and
    does not ask for the rest. Within one opening the order is not always
    the order of deposit.
  - With the per-peer limit raised to 1000 (`COUNT=100`, `COUNT=101`,
    `COUNT=120`, one run each): all are kept, and 100 waiting documents
    are handed at one opening and acknowledged at once. With 101 or more, every waiting document is handed again at the next
    opening (101: 101, 101, 0; 120: 904 handings in 9 openings): the
    binding acknowledges all it collected in one `messages-received`, and
    the mediator refuses one that names more than 100 and tells the
    client `w.m.protocol.pickup.messages_received.limit`, which the
    binding only logs. None is lost.
  - A document collected and not concluded is handed again at the next
    opening, with nothing kept on the device; after a conclusion whose
    acknowledgement went out it is not handed again (watched for 4 s). A
    conclusion is local: where the mediator went away before the
    acknowledgement was out, the document was handed again at the next
    opening. The probe reads from the adapter's ack state whether the
    acknowledgements went out and says so with every such statement.
  - Both ends gone in between (`PHASE=leave`, then `PHASE=return`): the
    sender deposits an entry and, apart from it, 20 000 bytes, and ends;
    the device opens later, is handed both, ends before it concludes, is
    handed both again, concludes, and is handed neither at a third
    opening. A return that breaks off is run again from its state file;
    one that broke off inside an opening that concludes gives no result. The same with the mediator restarted in between, and with
    the mediator and its Redis restarted (`docker compose restart`).
  - Size: a stand-in for a sealed envelope of 87 557 bytes is handed over
    unchanged; one of 87 561 bytes, and one of 90 112, the mediator
    accepts and the receiving adapter drops as over its `payload-bound`
    (acknowledged, so it is not handed again). The sender's adapter holds
    them as `accepted`.
- `live-delivery-probe.mjs` — the full delivery contract live: a
  lib-sealed document, the staged `receive()`, a signed `delivery-ack/0.1`
  back, the trias closing `accepted → delivered`.
- `live-interop-probe.mjs` — the adapter against a foreign Trust Task
  consumer on the same mediator (`FOREIGN_DID`, its did:key; `EXPECT`
  `unsupportedType`, `next-step` or `indeterminate`): the consumer of
  `trust-protocol-interop-double` (Rust: `trust-tasks-rs` and
  `trust-tasks-tsp` 0.36.0, which write `trust-task-error/0.6`;
  `affinidi-tsp` 0.3.0) dispatches the carried
  document by its `type` without opening the seal and answers the
  authenticated sender; the probe files the document as a holder's
  custody entry (`reconcile`), checks that the adapter binds the answer
  and carries it in the collection (`collect().answers`, with the report a
  host records at its holder), that the answer stays at the mediator
  until `conclude` (it closes the opening without one and binds the
  redelivered answer in the next), and that nothing comes after the
  conclusion (profile RLTP-VTI-5065, 5070, 5080). `CROSS_OPENING=1` closes the adapter
  right after the acceptance and opens a new one over the same
  relationship, which files the document as the holder offers it for
  binding (RLTP-VTI-5065) and binds the answer the mediator kept;
  `REGISTER_FIRST=1` registers that opening before it reconciles, so the
  answer arrives first and is held until the reconcile. With
  `EXPECT=indeterminate` (the double with `--indeterminate`) the answer
  is a retryable `indeterminate`: the probe checks that it is bound to
  the carried document (the collection carries it for that submission
  with the diagnosis `{ code: 'indeterminate', retryable: true }` beside
  the unchanged `accepted` report), that the submission stays
  `accepted`, that it is acknowledged at the conclusion, and that a
  later opening receives nothing (profile RLTP-VTI-5020, 5080). The
  probe prints the type and code of every answer.

## Measurements

Mediator 0.45.0 at
`did:webvh:QmUTUkdHgppiciLpqcxkTi6Pbc9VuZzWXvH4L2Dk2dY2WL:mediator.web-of-trust.de`
(local direct delivery allowed), 27.10.2026, one run each:

| Probe | `routed` | `direct` |
|---|---|---|
| `live-probe.mjs` | PASS: 657 B payload → inner 984 B → outer 1392 B, delivered after 282 ms; reply 635 B → 963 B → 1371 B, 262 ms | PASS: 657 B → 984 B, 270 ms; 635 B → 963 B, 258 ms |
| `live-delivery-probe.mjs` | PASS: document 1105 B → 1434 B → 1842 B, ack 1647 B → 1974 B → 2382 B, deposit → ack validated 569 ms | PASS: 1105 B → 1434 B, ack 1646 B → 1974 B, 529 ms |

After the update to 0.66.0 (18.12.2026), `live-delivery-probe.mjs` passed
against the same DID in both forms, with the same sizes (inner 1434 B,
outer 1842 B in `routed`).

`live-interop-probe.mjs` (28.10.2026, profile 0.30, library 0.10.1,
the double on `trust-tasks-rs` and `trust-tasks-tsp` 0.36.0), each cell
one run: the answer bound by the carried document's `id`, carried in
the collection with its report, still at the mediator when the opening
closed without a conclusion (delivered again and bound again in the next
opening), acknowledged at the conclusion, and nothing delivered after it.
Every refusal arrived as `trust-task-error/0.6`.

| Variant | `routed` | `direct` |
|---|---|---|
| no handler (`unsupportedType`), same opening | PASS: `trust-task-error/0.6`, `failed(rejected-by-receiver(unsupportedType))` | PASS |
| no handler, `CROSS_OPENING=1` | PASS | PASS |
| no handler, `CROSS_OPENING=1 REGISTER_FIRST=1` | PASS | PASS |
| `--next-step`, same opening | PASS: `accepted`, `held` | PASS |
| `--next-step`, `CROSS_OPENING=1` | PASS | PASS |
| `--next-step`, `CROSS_OPENING=1 REGISTER_FIRST=1` | PASS | PASS |
| `--indeterminate` (`EXPECT=indeterminate`) | PASS: `trust-task-error/0.6` `indeterminate`, `retryable: true`; bound (diagnosis in the collection beside the unchanged report), stays `accepted`, acknowledged at the conclusion, nothing again | PASS |

The binding envelope and the carried document add about 400 bytes to a
sealed envelope; the routing layer about 408 bytes more. A routed message
whose inner and outer sender are the same connection DID is relayed.

## Operating facts

1. The mediator relays a TSP frame only when the sender VID of its
   envelope is the socket's authenticated DID (measured at mediator 0.44
   with Rev 2 and Rev 3 frames): a frame with another sender vanishes
   without a problem report. Every layer this wire sends carries the
   connection DID, the socket's DID.
2. `register()` is the transport admission: it opens the ATM session and
   the pickup socket; `collect()` has no wire traffic of its own.
3. The mediator routes on the envelope's receiver VID; a keylist is not
   needed for did:key clients.
4. `accepted` means the frame went onto the socket; only the signed
   acknowledgement, or a counterpart's answer, says more.
5. Mode `direct` needs a mediator that allows local direct delivery
   (0.45: `LOCAL_DIRECT_DELIVERY_ALLOWED=true`; code default `false`).

## Running

```sh
cd binding && npm ci --ignore-scripts
export MEDIATOR_DID=...                              # a TSP 1.0 mediator (≥ 0.45), required
RLTP_LIVE_MEDIATOR=1 npm run probe
RLTP_LIVE_MEDIATOR=1 node live-delivery-probe.mjs
RLTP_LIVE_MEDIATOR=1 RLTP_WIRE_DEPOSIT=direct npm run probe
RLTP_LIVE_MEDIATOR=1 FOREIGN_DID=did:key:... EXPECT=unsupportedType node live-interop-probe.mjs   # or next-step, indeterminate
npm test                                             # offline
RLTP_WIRE_DEBUG=1 ...                                # frame sizes, dispatch errors
MEDIATOR_ALLOW_INSECURE=1 ...                        # a local instance over http/ws
```

The probes import `../lib/dist`; build the library first.

## Open

- `queueEmpty()` (RLTP-VTI-7150) is an approximation; a frame that
  arrives after the quiet second is not covered. A status request over
  Pickup 3.0 is outstanding.
- Problem reports are not correlated with a deposit; a refusal of the
  routed form (`WireError('routed-refused')`) is never raised (profile
  Open Issue 2).
- The change of the direct TSP peer under an unchanged `C` is not served
  (RLTP-VTI-7120, profile Open Issue 7).
- The wire forms no TSP relationship (`XRFI`/`XRFA`); incoming
  relationship frames are logged and dropped (profile Open Issues 9, 15).

## shared-connect (dev only)

Two command lines for the shared connection ceremony across apps
(`lib/src/shared-connect.ts`, `vectors/shared-connect.json`;
trustoverip/dtgwg-trust-tasks-tf#1034, dtgwg-vti-spec#86), both gated by
`RLTP_LIVE_MEDIATOR=1`:

Both CLIs carry frames only; the enactment itself runs in the library's step
machines (`sharedConnectFlow.Inviter` / `Responder`, `lib/src/shared-connect-flow.ts`),
the same code the app will use.

- `shared-connect-invite.mjs`: makes a per-encounter `did:peer:2` naming
  the mediator as its TSP relay, shows the link, logs in at the mediator
  under that DID, answers a relationship-forming XRFI from a sender it has
  never seen with XRFA while the link is live, accepts the propose, issues,
  receipts the counterpart's issue, writes every document to `--out`.
- `shared-connect-respond.mjs <link>`: the scanner side: logs in at the
  relay the link names under a fresh `did:peer:2`, sends XRFI and the
  propose, receipts the inviter's credential, issues, waits for the receipt.
- `shared-connect-loopback.mjs`: both sides in one process over real TSP
  frames, no network, once with did:peer:2 and once with did:peer:4.

Both CLIs take `--did peer2|peer4`. At `mediator.web-of-trust.de` only
`peer2` logs in: the mediator's authcrypt login does not resolve did:peer:4
(403 `e.p.message.unpack`, measured 6 November 2026).

Documents travel as TSP 1.0 `direct` messages (HPKE-Base to the
counterpart's X25519 key, signed by the sender's Ed25519 key, both from the
`did:peer:2`), inside the registry's TSP binding envelope
`{ type: "https://trusttasks.org/binding/tsp/0.1/envelope", document }`;
the inviter answers in the form the counterpart used (bare or enveloped).
The CLIs are dev runs: the inviter accepts the first valid propose without
a person confirming, where the app shows the (unverified) name from the
propose and asks first; `inviter.json` writes the handle (`_id`) to disk;
no `trust-task-error` (a decline) is handled. The mediator needs open
sign-up and direct delivery for logged-in senders,
which `deploy/mediator` in `real-life-org/web-of-trust` configures. A run
on 6 November 2026 against `mediator.web-of-trust.de` completed the
enactment in six seconds.

## Waking: what concerns our wire (dev only)

`live-wake-probe.mjs` measures, at mediator 0.66.0 (`v0.66.0`, commit
`a261b778`), what of `messaging/wake/set/0.1` and `messaging/wake/request/0.1`
depends on our TSP wire: the queue id a sender predicts, the proofs, and the
ring as a gateway receives it. A test receiver R stands in for the push
gateway: a DIDComm account at the mediator whose `did:peer:2` names the
mediator as its `DIDCommMessaging` service, which `wake/set` takes as
gateway. The guest at a foreign mediator is in its own section below. The
mediator's rules for when to ring are documented below from its source and
tests, not measured here.

Each case states before it runs what it will show and by which
observation:

| Case | Statement | Evidence |
|---|---|---|
| `qid.routed`, `qid.direct` (M1), `qid.routed.M2` | the queue id A computes before sending, `hex(SHA-256(UTF-8(base64url(inner TSP bytes))))`, is the one the mediator stores the message under for B, the one B is handed it under, and the one that rings; the hash of the binary bytes, the id of the same carried sealed-envelope document packed a second time, and its `sealedEnvelopeId` ring nothing | the mediator's store (`MSG:<id>:<hash of B>` in its Redis); B's own computation on receipt; R's record: no ring in each wrong id's window, exactly one valid ring for B's handle in the predicted id's |
| `proof.set.*`, `proof.request.*` | for a valid proof, none, a wrong signature, `assertionMethod`, another issuer and an `issuedAt` 10 minutes back: the answer or the refusal with its code, in the mode the running mediator parsed (its log) | the requester's record |

Three parts decide, and nothing else:

- `wake-check.mjs` checks a document against the registry's schemas: the
  framework envelope its task names (0.5 for `push/wake/0.2`, 0.6 for the
  two `messaging/wake` tasks) and the payload or `$defs.Response`. Then it
  checks a small profile per task (the members that must be there and the
  only ones that may), the `authentication` proof by the issuer (for a
  `did:peer` also through the library's `verifyStep`), issuer, recipient and
  the request answered. A refusal, a DIDComm problem report, has a checker
  of its own. The schemas are fixed copies in `wake-schemas/`
  (`trustoverip/dtgwg-trust-tasks-tf` at `c0444b80`, with the bundles mediator
  v0.66.0 ships; files and hashes in `MANIFEST.json`).
  `test/wake-schemas.test.mjs` checks the hashes, checks that the registry's
  schemas are the mediator's bundles once their references are inlined, and
  checks that every invalid example of the registry is refused. Validated
  with ajv 2020, `$anchor`, union types, and `date-time` and `uri` formats.
  ajv is a dev dependency of `binding/` for this, the version the
  repository root uses.
- Every party is fresh per case and records, in one append-only log, all it
  sends and is handed: TSP frames (the mediator's answers, peer mail),
  DIDComm messages of any sender whose DID resolves offline, frames that did
  not open, the errors the session reports, and the opening and closing of
  its connection. A frame handed twice is logged twice (`wake-kit.mjs`,
  `Party`).
- `wake-judge.mjs` reads those logs, the store readings and the statements,
  and returns pass, fail or open. A contradiction is fail. Missing or
  ambiguous evidence is open: no answer, a gap or an error in a receiver's
  log, a frame that did not open, a store not read. Pass needs every
  statement borne out and every observation in the case's window explained
  by one; an observation no statement explains (an extra ring, an answer to
  nothing asked, a second mail) is fail. "No ring" holds only for a window
  in which R's log shows its connection open from start to end with no error
  in it. The metrics of the mediator are printed and never judged.
  `test/wake-judge.test.mjs` runs the whole way offline, from real TSP
  frames of a fixed mediator identity through the recorder to the verdict.
  It covers a clean run, the loop review's trace (the ring in a wrong id's
  window and none for the predicted one), and duplicate, foreign, late,
  invalid and missing rings, deviant, extra and missing answers, wrong
  codes, gaps and errors.

The parties' network ways are bound to the mediator's host and port before
the first contact (`localTransport`: `127.0.0.1:7037` for M1, `127.0.0.1:7038`
for M2, `http:` and `ws:` only), on top of the net policy that admits
`127.0.0.1` alone; `test/wake-kit.test.mjs` shows with a counting transport
that a refused target is never called. That no relay was observed is not
that relaying is off: both composes keep `ENABLE_INTER_MEDIATOR_RELAY` as in
production.

```sh
cd binding/test-mediator-2
# the setup of "A local test mediator" above, with
#   --public-url "http://127.1:7038/mediator/v1"
docker compose up -d
cd ..
RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID="$(sed -n 's/^MEDIATOR_DID=//p' test-mediator/.env)" \
  MEDIATOR_DID_2="$(sed -n 's/^MEDIATOR_DID=//p' test-mediator-2/.env)" \
  node live-wake-probe.mjs        # CASES=qid,proof selects; DOCKER names docker if needed
```

`TRUST_TASK_VERIFICATION=enforce docker compose up -d` starts a mediator in
`enforce` (default `warn`, as in production).

### Results

18 December 2026, mediators restarted before each run:

- In `warn`, two full runs of 15 cases, all pass.
- In `enforce`, the 12 proof cases, all pass.

The windows for "no ring" ran 1500 ms after the awaited answer.

| Case | Result |
|---|---|
| `qid.routed`, `qid.direct`, `qid.routed.M2` | pass. The store holds the message under the predicted id for B; B is handed it under that id; each wrong id is answered `{}` and no ring comes in its window; the predicted id gives exactly one valid ring for B's handle |
| `proof.request.valid` | answered `{}`, no ring (the id names nothing stored) |
| `proof.request.none` | refused `e.p.proofRequired` |
| `proof.request.wrongSig`, `.assertionMethod` | refused `e.p.proofInvalid` |
| `proof.request.foreignIssuer` | refused `e.p.identityMismatch` |
| `proof.request.expired` | refused `e.p.expired`, in both modes |
| `proof.set.*` in `warn` | all six answered `{ "wakeCapable": true }` |
| `proof.set.*` in `enforce` | refused: a wrong signature, another issuer, an old document, with the same codes; answered: no proof, `assertionMethod` |

B's `wake/set` answer was handed to B a second time when it connected again
(identical bytes, reported, one answer). A deposit was not checked
separately when it was accepted. The case shows only what follows from it.

### Identities

The test mediator's `did:peer:2` from `mediator-setup --protocol tsp` is
522 bytes: 110 for DID and keys, 206 for the DIDComm service, 120 for the
authentication service, 86 for the TSP service (decoded from the DID). That
is over the gateway's 512 bytes for `allowedTriggers` and the `mediator`
field. The second mediator, set up with `http://127.1:7038/mediator/v1`, has
506 bytes and passes `qid.routed.M2`. R's DID is about 850 bytes. The
production mediator's DID in `deploy/mediator/did/did.jsonl` of
`real-life-org/web-of-trust` is 81 bytes (read there, not by the probe).
`--protocol tsp` writes DIDComm services, and the mediator rings over
DIDComm.

### When the mediator rings: from its source and tests

The rules, from the source at v0.66.0 ([`request.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs),
[`limits.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/limits.rs), [`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs)) and the mediator's
own end-to-end tests ([`wake.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs)). The probe does not judge these.
Earlier runs of this bench, with a judge that review found too lenient,
observed the same; they are listed as observations, with that limit.

| Rule | Source and upstream test | Observed here earlier, not judged |
|---|---|---|
| a handle is held when the gateway resolves with a `DIDCommMessaging` service and `keyAgreement`; absence clears | `set.rs`; [`wake_set_holds_a_reachable_handle_and_absence_clears_it`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L285) | `wakeCapable: true` for R; cleared: `no_handle` |
| no account, no handle: nothing rings, the answer is the same | `request.rs` rule 1; [`no_handle_and_no_account_ring_nothing_and_answer_the_same`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L390) | `no_account`, `no_handle`, `{}` |
| delivered mail rings nothing | rule 2; [`delivered_or_foreign_mail_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L421) | collected and acknowledged mail: `armed` (the message is gone) |
| for a message whose envelope names no sender, holding the id is the binding | rule 3; [`anoncrypt_mail_rings_for_whoever_holds_its_id`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L460) | a DID that never logged in rang B with the queue id of a message another party deposited |
| a requester on the addressee's access list rings nothing | rule 4; [`a_blocked_requester_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L477) | `blocked` (set by the administrator over DIDComm; over TSP its update is refused, `e.p.permissionDenied`) |
| an online device is not rung | rule 5; [`an_online_device_is_not_rung`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L500) | `online` |
| each message rings once; per pair 1 a minute and 10 a day, per addressee one ring per 15 s and 30 an hour | rules 6, 7, `limits.rs`; [`the_rate_limits_hold`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L522) | `already_rung`, `rate_limited`, `coalesced`; 10/day and 30/h not run |
| mail older than 600 s rings nothing | rule 2; [`stale_mail_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L549) | `stale` after 610 s |
| a request ahead of its mail is held 120 s | arming; [`a_request_ahead_of_its_mail_rings_when_the_mail_arrives`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L596) | `armed`, then `rung` or `online` when stored |
| an unproven request is refused | [`an_unproven_request_is_refused`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L647) | measured here, `proof.request.*` |
| `tokenUnregistered` drops the handle, `notAllowed` stops ringing it | `ring.rs`; [`token_unregistered_drops_the_handle_and_not_allowed_stops_ringing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L678) | not observed (needs the gateway) |

Two consequences for the app, from the source, supported by those earlier
observations:

- **A ring can be lost while its ids are spent.** The mediator marks the
  named ids as rung before it checks the budget and sends
  ([`request.rs` rules 6, 7](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs#L322-L349)). The ring is a DIDComm
  message valid 300 s ([`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs#L101-L136)). A gateway away
  longer gets nothing, and a later request naming the same ids meets
  `already_rung`. Observed earlier: after 310 s `already_rung`, the receiver
  handed nothing on its return, after 610 s `stale`.
- **Every deposit followed by a request rings, acknowledgements included,
  and a repacked message is a new id.** The `delivery-ack` is mail like any
  other, and each packing gives a new queue id. Which deposits ask for a wake
  has to be decided above the wire. Observed earlier: a sealed
  `delivery-ack` rang its sender; the same content packed twice was stored
  twice, the second request `rate_limited`.

### The guest at a foreign mediator

Two local mediators, no relay configured between them and none observed. A's
home is M1. A comes to M2 under its connection DID, logs in there, deposits
for B (home M2) and asks M2. The case is the queue id case at M2, judged the
same way: store, B's reception, no ring for the hash of the binary bytes,
the id of a second packing or the `sealedEnvelopeId`, and exactly one valid
ring for B's handle for the predicted id. It runs for each identity form on
its own. Two full runs of all 18 cases on restarted mediators, 18 December
2026, all pass:

| Case | A's connection DID | Result |
|---|---|---|
| `guest.peer2` | the shared-connect `did:peer:2`, 844 bytes, `tsp-mediator` service naming M1 | pass |
| `guest.didkey` | the `did:key` the library derives from a carrier context (`seedKeys(…).carrierContext(nonce, M2)`) | pass |
| `guest.accountless` | a `did:peer:2` that never logged in at M2 | pass |

In `guest.accountless`, G deposits for B at M2. The never-logged-in DID
then sends a request naming G's queue id as authcrypted DIDComm to M2's
`/inbound`, without a session: HTTP 200 and exactly one valid ring for B's
handle. The same request over TSP without a session: HTTP 401, no ring in
its window. Holding the queue id of a TSP message is the binding: a party
that did not deposit the message rang for it.

Observed, not judged: A had no account at M2 before its login and has one
after it (role 0, `ACLS 0x159`, the compose's `GLOBAL_DEFAULT_ACL`); the
never-logged-in DID has none afterwards. The answer to its DIDComm request
was not observed: no receiving path is set up for it.

That the wire carries the guest case does not mean the app can: the
delivery adapter wants one carrier for both sides
(`lib/src/adapters/vti-mediator.ts`).
