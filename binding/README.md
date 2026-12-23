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
- `live-http-release-probe.mjs` — the whole round of a device that holds
  no socket, on the mediator's own routes (`POST /fetch`,
  `DELETE /delete`, `POST /inbound`), below this binding, whose wire
  collects and acknowledges on its socket only. The documents are
  stand-ins for sealed envelopes; the probe opens the TSP message and
  reads the binding envelope, no holder takes part. On 19 December 2026
  against the local test mediator (mediator 0.66.0), three runs, and the
  step with waiting documents also with `COUNT=99` (three runs) and
  `COUNT=120` (two runs); the same each time but for the times and for
  how often the mediator repeated a report. The probe keeps apart what
  it saw, what it saw to be absent and what it could not determine: a
  failed request is named as such where its result would be read, what
  rests on a release is measured only where an answer named the id as
  released, and an answer that comes back after its time of waiting says
  nothing of that time (`observe.mjs`, tested over a simulated clock in
  `test/observe.test.mjs`). What was seen:
  - A device authenticated and never opened a socket; the peer then
    deposited two documents. Asked for over `/fetch` (policy
    `DoNotDelete`) both were there, as the bytes the peer deposited, and
    in each of three further fetches. The id of each message was the
    SHA-256 of its text, the name this binding's acknowledgement uses.
    (`live-device-leg-probe.mjs` has the device that never authenticated:
    nothing is kept for it.)
  - After a `/delete` of the first (200, the id named as released) the
    next fetch gave the second alone, and a socket the device then opened
    with this binding was handed the second and not the first (watched for
    3 s). A second `/delete` of that id, and one of an id the mediator
    never held, answered 200 with the id named as failed, both with
    `w.m.database.message.delete.not_found`.
  - The acknowledgement of Message Pickup 3.0 (`messages-received`), as
    this binding sends it on its socket, posted to `/inbound`: 200, and a
    fetch 500 ms later gave the other document alone.
  - The delete policies of `/fetch`, each on a document that was there
    before: under `DoNotDelete` and `OnReceive` a fetch 500 ms later gave
    it again; under `Optimistic` the fetch gave it and the fetch 500 ms
    later did not.
  - Beside a device of the same connection DID that holds the socket, in
    separate runs: (a) that device collected a document and never
    concluded it, the other session fetched it and released it over HTTP;
    closed and opened again, the socket device was not handed it within
    3 s. In the control, the same in every step but the release (the
    other session fetched the document too), it was handed it again. (b)
    Released over HTTP first and concluded on the socket afterwards: the
    acknowledgement went out, and in the second after it the wire logged
    no report from the mediator. (c) A document collected on the socket
    was in the other session's fetch before the conclusion and not in one
    fetch after it; a `/delete` of it then named it as failed
    (`not_found`).
  - A `/fetch` that asks for more than 100 messages and a `/delete` that
    names more than 100 ids were answered 400
    (`e.p.api.inbox_fetch.limit`, `e.p.api.message_delete.limit`, each
    naming 100). With `start_id` set to the `receive_id` of the last
    message of the page before, pages of ten gave every waiting document
    once, in the order of deposit, up to an empty page, with nothing
    released (the entries are checked as they came, nothing removed: no
    message twice on a page or on two pages; `paging.mjs`, tested in
    `test/paging.test.mjs`); a fetch without `start_id` afterwards
    gave the first ten again. Released in lists of at most 100 (99
    documents in 25 to 77 ms), a count a second later was 0.
  - Of 120 documents handed to the sender's adapter, which held all as
    `accepted`, 100 different ones were in the inbox (the stack sets the
    limit per sender and recipient to 100), and the sender's wire logged
    `e.p.limits.queue.peer` (16 and 20 times; the report names no
    deposit).
  - The probe counted the waiting documents every 100 ms. The first row
    of eleven equal counts began between 8 ms and 4 s after the last
    document was handed to the sender's adapter. Where it began late, the
    first count had been lower (15 of 30, 47 and 54 of 99, about 10 ms
    after the last deposit): documents the adapter held as `accepted`
    were not in the recipient's inbox then. When each deposit reached the
    inbox the probe does not measure.
  - The round from both ends: the device deposited over `/inbound` (this
    binding's wire over a stand-in socket, status 200); the peer, asked
    every 100 ms, held the document at the second asking, concluded and
    answered; the answer was in the device's fetch within
    130 ms of the first asking and was released; 455 to 760 ms in all.
  - A new authentication between a fetch and its release: the new
    session released the first document by the id the old one had
    fetched; the old token still fetched afterwards (the second document
    alone) and released the second.
  - The device gone between a fetch and its release (`PHASE=leave`, then
    `PHASE=return`, one run each way): back under a new authentication,
    with nothing in between, with the mediator restarted, and with the
    mediator and its Redis restarted (`docker compose restart`), a fetch
    gave both documents under the ids of the fetch before, and a
    `/delete` of the first by that id released it.
  - The access token ended between a fetch and its release (`TOKEN=1`,
    two runs): 30 s after the end the mediator had named for it, a fetch
    and a `/delete` under that token were still answered 200 and the
    `/delete` released; 120 s after, both were answered 401 (`Expired
    token`), and under a new authentication a fetch gave both documents
    and a `/delete` by the id fetched under the old token released.

  - A request broken off while it was under way (`BREAK=1`, 20 December
    2026, three runs). The probe sets a break 0 to 8 ms after it starts a
    request, 14 per kind and run, each in a fresh inbox that holds the one
    document, and fetches the inbox again 300 ms later. Only requests
    that ended by the probe's own break count; those answered before it
    do not. Of 22 `/delete` requests broken off, the id was not in the
    later fetch after 14, and a `/delete` repeated then named that id as
    failed (`not_found`, all 14); after the other 8 the id was in the
    later fetch, and the repeated `/delete` named it as released (all 8).
    Of 10 `/fetch` requests under `Optimistic` broken off, the id was in
    the later fetch after all 10; in an earlier set of three runs it was
    missing after 2 of 11, and the device had read no complete answer.
    Of 10 under `DoNotDelete` broken off, the id was in the later fetch
    after all 10.
  - The mediator killed between a fetch and its release (`PHASE=leave`,
    `docker kill`, `docker compose start`, `PHASE=return`, one run each):
    with the mediator alone killed, both documents were there afterwards
    under their ids, and the release took. With the mediator and its
    Redis killed, both were gone: the test stack runs Redis with
    `--appendonly no` and names no Redis volume in its Compose file. The
    same with Redis started with `--appendonly yes --appendfsync
    everysec`: both were there. The kill came three seconds after the
    deposit; a failure right after a deposit was accepted is not measured.

  What follows for a device that works over HTTP, as a reading and not as
  a measurement: fetch with `DoNotDelete` and release after the document
  is written (under `Optimistic` a device that ends in between has
  nothing to ask for again, unless another copy exists); a release may be
  repeated, the answer does not tell a repeated one from an unknown id,
  and after 14 of the 22 releases broken off above the id was missing
  from the trial's own inbox (read here as: the release was carried out,
  which the probe does not observe directly), so a device that read no
  complete answer repeats the release and takes either answer;
  and at a shared address a release by one session ends the document for
  the other, so which device may release is a rule the devices keep.

  What the probe does not say: where in a request a break fell (before
  it left, at the mediator, on the way back) is not observed, only what
  held afterwards; every
  "not handed" and "not in a fetch" holds for the one fetch or the
  seconds named; the device learned of a document by asking, and no other
  way of telling it was tried.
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

## Looking for mail without collecting it (dev only)

`live-pickup-cost-probe.mjs` measures what it costs a device to look, for N
relationship accounts, whether mail waits at the mediator, without
acknowledging anything and without opening a TSP envelope. It runs against
the local test mediator only and refuses endpoints off the loopback address.
Every recipient account has its own identity (fresh root and carrier nonce),
its own authentication, token and connections; every account has its own
sender, also a fresh identity. Nothing is shared towards the mediator.

Three ways to look, each with a full authentication per look (`full`) and
with the token of the account's first sign-in (`token`), 1, 8 and 32 looks
at a time, the accounts in a new order every pass:

- `fetch`: `POST /fetch`, `DoNotDelete`, limit 100. A message counts as the
  account's only where its `to_address` is the SHA-256 of the account's DID,
  its id is the SHA-256 of its text, and that id is one the mediator named
  as stored when the account's sender deposited it.
- `socket`: a WebSocket with `live-delivery-change`; TSP frames are counted
  by id (SHA-256 of the frame text), never opened or acknowledged. The
  mediator answers the change with a Message Pickup 3.0 `status` threaded
  to it (`thid`); the look ends when that status has come and at least as
  many different frames as it names. "Empty" is that status naming 0, never
  a quiet socket.
- `status`: a Message Pickup 3.0 `status-request` posted to `/inbound`. The
  mediator answers in the HTTP answer (`data.Ephemeral`, a DIDComm `status`
  threaded to the request, for this recipient, with `message_count`, which
  counts waiting TSP frames). It names a count, no ids.

Every step on the wire writes to a log what was sent, received or seen, by
account and with its time: sign-ins, deposits and their answers, looks,
frames, acknowledgements, the kill, inboxes read again. Every conclusion is
drawn from that log in one place (`conclude` in `pickup-cost-log.mjs`) and
names the entries it stands on. It is `fail` where an entry shows the
opposite, `not run` where an entry it needs is missing, `open` where one
leaves it undetermined, and `pass` otherwise; the settings of a run are no
evidence. `test/pickup-cost-log.test.mjs` takes a log on which everything
passes, removes one kind of entry at a time, and no check that stood on it
may still pass.

Every HTTP answer (sign-in, `/inbound`, `/fetch`) goes through one reader,
which counts neither the status nor the body alone: a success is HTTP 200
with a body that names 200 and `errorCode` 0, an error is a 4xx or 5xx the
body names too, anything else is unclear. A deposit is `stored` only on a
success that names exactly the recipient and the id the probe computed, and
no error. It is `refused` only on a `DIDCommProblemReport` with an `e.p.`
code on a 4xx, or with one of the three `e.p.limits.queue.*` codes on 503:
the mediator answers its queue gates with 503, and checks them before it
stores (`queue_limits.rs`, `store_envelope`, tag v0.66.0). Every other
deposit is `undetermined`, a 503 of the store included, since the message
may be there: how many wait is then open. The setup is established only
where every deposit was shown stored; the run has no verdict (exit 2)
otherwise.

A look is `mail` or `empty` only where the mediator's complete answer
matches what was stored for that account: for a fetch or a socket the
different ids are the stored ones, for a status, which names no ids, the
count is a non-negative integer as sent and equals the number stored. A
complete answer that differs is `mismatch`; a missing, malformed or
unthreaded answer, or one cut by the deadline, is `no-answer`, with each
missing part named (`socket`, `status`, `frames`); something addressed to
another account is `foreign`. One deadline (`CHECK_MS`, 10 s) covers a look
from its start, the sign-in and an acknowledgement included; the socket is
closed however the look ends, and cut where the deadline has passed. What
comes later enters neither the look nor the log.

A presence check passes only where, after the step it names, every
account's whole inbox was fetched again and holds every stored id under its
own account. The checks: before the looks; after a child process that looks
over the socket was killed; after the passes, each method having had a whole
answer from every account with mail. The check after the kill needs the
first frame that is a stored test message, the SIGKILL sent at least 200 ms
after it, and the child's end by that signal. The closing message names
these checks and speaks for them alone; the single looks, the boundary and
the control are reported apart.

`ACK=child`, `ACK=fetch` or `ACK=socket` is the counter-run: that one look
acknowledges what it found, and the presence check after it must fail. It is
shown only where acknowledgements of stored messages were sent and these
messages are gone; without one it is `not run`. An acknowledgement that
fails or outlasts the deadline has no entry of its own; what the look had
seen by then stays as it is. It never exits 0: 1 where
the loss was shown, 3 where not. Settings that would leave a check empty, or
that show nothing together, are refused at the start, as is a mediator DID
other than a `did:peer:2`, before it is resolved.

What runs on the wire is in `pickup-cost-io.mjs`, with the wire handed in;
`test/pickup-cost-io.test.mjs` runs those functions over a simulated
mediator, with answers lost, late, unreadable or unthreaded, sockets refused,
closed or never closing, and a child process that ends on its own or never
gets a frame. Bytes are what the probe's own TCP sockets wrote and read
(HTTP and WebSocket framing, no TCP/IP headers, no TLS); the mediator's side
is not measured.

### Results

The figures in this section are those of one quiet run at commit `d57089d6`,
23 December 2026, local test mediator 0.66.0 (the image of
`test-mediator/docker-compose.yml`, freshly started), on a laptop (AMD
Ryzen 7 PRO 6850U, 16 threads, Linux 6.14, Node 24.21.0), mediator and
probe on the same machine. One run of the whole matrix (10 and 300
accounts; every third account holds two test messages of 1428-byte frames,
the rest none), started after a minute in which `ps` showed no other process
above 30 % of a core, nor did it during the run, sampled every 5 s (`ps`
averages over a process's lifetime, so a short burst would not show). At that
commit a look had a deadline for each of its requests instead of one for all
of it; no completed look came near either (the slowest in the latest run
below took 0.9 s), so the figures of completed looks stand. With 8 or 32 looks at a time a look also waits for the
probe's single JavaScript thread, so there the time of the pass is the
figure to read.

Per account, 300 accounts, one look at a time (median; bytes out / in):

| Look | full sign-in | valid token |
|---|---|---|
| `fetch`, empty | 7 ms; 3556 / 1795 B | 1 ms; 536 / 347 B |
| `fetch`, two messages | 3556 / 6329 B | 536 / 4881 B |
| `socket`, empty | 17 ms; 6229 / 5336 B | 11 ms; 3209 / 3888 B |
| `socket`, two messages | 6229 / 9301 B | 3209 / 7853 B |
| `status`, empty / two messages | 15 ms; 6096 / 5413 and 5541 B | 8 ms; 3076 / 3965 and 4093 B |

The first sign-in of an account (setup) took 7 ms (median) and
3020 / 1448 B. A full sign-in costs about the same in every look.

Every look in the run was `mail` or `empty` (the mediator's answer matching
exactly what was stored for the account) except in two passes below; no
look was `mismatch` or `foreign`.

All 300 accounts in 30 s: yes for `fetch` and `status` in every setting
(slowest pass: 4.5 s, `status`, full sign-in, one at a time; fastest:
0.12 s, `fetch` with token, 32 at a time). For `socket` yes at 1 and 8 at a
time (slowest 5.2 s). At 32 at a time 299 (full sign-in) and 290 (token) of
300 accounts had a confirmed answer; the others had an open socket and the
change sent, and no `status` threaded to it came within the 10 s deadline
(some had their frames). The mediator logged `Streaming subscriber lagged,
dropped N live notifications` 5 times in the run. Earlier runs of the same
step, before the judge was tightened, gave 292 to 299 of 300 at 32 and 262
and 267 at 64.

Carried again: each of the 200 stored messages of the 300 accounts was
carried in every one of the 6 `fetch` passes and every one of the 6
`socket` passes (no message missing in a pass, none repeated within a
look): 1200 transmissions and 2 284 800 bytes of message text per method,
1904 bytes each time. Nothing removes them, so the cost per look grows with
what waits. `status` carries none.

Presence: every stored message was there under its own account before the
looks, after the killed child, and after all passes. The abort was
observed both times: the child's first frame that was a stored test message
came 245 and 255 ms after its start, the SIGKILL went 200 ms later, and the
child ended by it (it had been handed 19 and 18 frames).

One sender, one account, deposits over HTTP `/inbound`: 99 and 100 were
all stored; a fetch (paged) and a socket each showed the ids of exactly
those, and a `status` named their number. The 101st was refused in the HTTP answer to its deposit (503) with
`e.p.limits.queue.peer` ("Too many messages already waiting for this
recipient"); the account held 100. Over HTTP the refusal reaches the
sender with the deposit it concerns; on the socket it does not
(`live-device-leg-probe.mjs` above).

A `status-request` on a socket: without live delivery no status threaded to
it came within 2 s (the socket stayed open); on a socket with live
delivery, sent after the status of the change, a status threaded to it
came.

A second run of the whole matrix the same day, at commit `144febc5` with the
stricter reading of the HTTP answers, ran beside other work on the machine
(load average 5.2 to 7.7 on 16 threads, up to several processes at a full
core). Its passes took up to 37 % longer and its times are not used here; it
confirms the verdicts. Setup: 208 of 208 deposits stored. Presence passed in
all six steps and both aborts were observed. No look was `mismatch` or
`foreign`, and the bytes per look are the same. All 300 accounts were
answered in 30 s in every setting but `socket` at 32 at a time (290 and
291); all 19 looks without an answer there lacked only the threaded
`status`, none lacked frames. The 101st deposit was refused with
`e.p.limits.queue.peer` on HTTP 503.

In that run the single socket looks at 99 and 100 waiting messages stayed
`no-answer`: no `status` threaded to the change came within 10 s, but one
without a `thid` did. Six further sockets at 99 and 100, each watched for
20 s: all frames came every time, within 80 ms; three got the threaded
`status`, three only one without a `thid`, naming the right count. The
mediator sends such a `status` after it dropped a live notification
(`resync` in `handlers/websocket/connection.rs`, v0.66.0). The probe does
not count it as the answer to the change; a client that waits for the
threaded one alone can wait in vain.

Two more runs, with verdicts drawn from the log and one deadline per look,
ran beside heavier work: at `5211d35c` (load average 9 to 19), and with the
probe as it is now (7 to 11). Their passes took up to 78 % and 127 % longer
than the quiet run's and their times are not used either. The bytes per look
are the same; only where a `status` without a `thid` came as well is the
average higher (at 32 sockets at a time). In both, all 208 deposits were
stored, all six presence checks passed, the kills went out 200 and 201 ms
after the first stored test message, no look was `mismatch` or `foreign`, and
the 101st deposit was refused as before. `socket` at 32 at a time: 291 and 297
of 300, then 300 and 299; the others lacked the threaded `status` alone.
Every other setting: 300 of 300 in 30 s. The socket looks at 99 and 100
waiting messages were `no-answer` for want of the threaded `status` in the
first of the two runs and showed all of them in the second. In both, the
three counter-runs (`ACK=child`, `fetch`, `socket`) each sent an
acknowledgement for all 8 stored messages; all 8 were gone and the presence
check failed (0 of 8), exit 1.

Not measured: radio and TLS costs, a phone, a mediator on another machine,
mailboxes with more than two messages per account outside the boundary
case, the mediator's resource use, and when a `status` lost in the socket
passes would have come.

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

## Waking: a measurement protocol of what concerns our wire (dev only)

`live-wake-probe.mjs` measures `messaging/wake/set/0.1` and
`messaging/wake/request/0.1` at mediator 0.66.0 (`v0.66.0`, commit
`a261b778`) where they depend on our TSP wire: the queue id a sender
predicts, the proofs, and the ring as a gateway receives it. A test receiver
R stands in for the push gateway. R is a DIDComm account at the mediator
whose `did:peer:2` names the mediator as its `DIDCommMessaging` service, and
`wake/set` takes it as gateway. The guest at a foreign mediator is in its own section below. The
probe is a protocol: three statements
are judged, and everything else it sees is printed with its sequence number
and time and judged by nobody. Its last line says how many statements were
judged and how many observations were printed, never that everything passed.

**Judged** (`wake-judge.mjs`: pass, fail on a contradiction, open where
evidence is missing or ambiguous):

| Statement | Cases | Evidence |
|---|---|---|
| The queue id A computes before sending, `hex(SHA-256(UTF-8(base64url(inner TSP bytes))))`, is the key the mediator stores the message under for B, and B is handed the message under that id. | `qid.routed`, `qid.direct` (M1), `qid.routed.M2` | one reading of `MSG:<id>:<hash of B>` in the mediator's Redis (present, absent, or a failed reading), and B's record |
| Every DIDComm message R is handed, at each arrival, either passes the ring checks or passes the status checks, and every arrival was read. Ring checks: the outer message (authenticated sender the mediator, `from` the mediator, `to` R alone, the envelope type, a message id, `expires_time` after that arrival) and the document (schema, profile, proof, parties). Status checks, for a message of the pickup status type: authenticated sender the mediator, a body with no member beyond the status members, `recipient_did` R, `live_delivery` a boolean. They show no more than that. | the same | R's record |
| Each proof case's request, written to the socket once, has exactly one answer, arrived after the write, which is the answer document or the refusal code expected. | `proof.set.*`, `proof.request.*` | the requester's record |

**Observed, with limits, not judged:**

- *No ring for a wrong id; one ring for the predicted id.* Printed per
  request with the range of sequence numbers it covers. The limits: the
  ring names no id, the mediator decides asynchronously
  ([`request.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs#L136-L148)), so a late ring of one request
  can fall into the next one's range; the receiver's record starts when the
  frame reaches its socket; the client library drops a TSP frame it has
  already handed over before our code sees it again.
- How many rings R received, and the content of each pickup status beyond
  the status checks (for instance its counts). Also the mediator's counters
  and its answers to the wrong ids.
- That no relay was observed. Relaying is not switched off: both composes
  keep `ENABLE_INTER_MEDIATOR_RELAY` as in production.

**How a document is checked** (`wake-check.mjs`):

- **Schemas.** The registry's schemas: the framework envelope its task names
  (0.5 for `push/wake/0.2`, 0.6 for the two `messaging/wake` tasks), and the
  payload or `$defs.Response`. They are fixed copies in `wake-schemas/`
  (`trustoverip/dtgwg-trust-tasks-tf` at `c0444b80`, with the bundles
  mediator v0.66.0 ships; hashes in `MANIFEST.json`).
  `test/wake-schemas.test.mjs` checks the hashes and checks that the
  registry's schemas are the mediator's bundles once their references are
  inlined. It also checks that every invalid example of the registry is
  refused.
- **Timestamps.** Read with the library's `calOK`: UTC, whole calendar, so
  `2026-02-31` is no date. That is narrower than RFC 3339, and it is what
  the mediator writes.
- **Profile.** A small profile per task: the members a document must carry
  and the only ones it may. For a ring that includes its payload: `handle`,
  `v`, `mediator`, and optionally `urgency`, as the mediator's
  [`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs#L45-L73) builds it. Nothing else is allowed:
  neither `ext`, which the registry would allow, nor `count`.
- **Proof and parties.** The issuer's `authentication` proof (for a
  `did:peer` also through the library's `verifyStep`), issuer, recipient,
  and the request answered.
- **Ids and odd values.** A document id that two different documents of a
  case use fails. Any JSON value gives reasons, never a throw.

A refusal, a DIDComm problem report, has its own checker. ajv is a dev
dependency of `binding/` for this, at the root's version.

**What is recorded** (`wake-kit.mjs`, `Party`):

- Every frame at the socket itself, synchronously, before the client library
  reads it: each frame in and out with its id.
- What the library then reads: TSP frames opened or not, DIDComm messages of
  any sender that resolves offline, session errors.
- The requests and deposits as written.
- HTTP requests and their status, and the connection opening and closing.

The judge works on a snapshot of these records and waits, bounded, until
every frame handed over has been read. A frame still unread is open. The
parties' network ways are bound to the mediator's host and port before the
first contact (`localTransport`). `test/wake-kit.test.mjs` shows with a
counting transport that a refused target is never called.
`test/wake-judge.test.mjs` runs the three statements offline from real
frames on a fake socket, through the real client library and the recorder,
to the verdict. It covers:

- answers before the write, missing, doubled, deviant or of another code;
- rings with another `to`, an expired `expires_time`, `ext`, `count`, an
  empty handle, an impossible date, a ring under the pickup status type, a
  reused document id, a frame not yet read;
- the store absent, unread or read twice, and B handed another id.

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
`enforce` (default `warn`, as in production). The probe reads the mode from
the running mediator's log.

### Results

18 December 2026, mediators restarted before each run: two full runs in
`warn` and one run of the proof cases in `enforce`.

**Judged.** Every judged statement passed: 18 of 18 in each `warn` run and
12 of 12 in `enforce`.

| Statement | Case | Result |
|---|---|---|
| queue id | `qid.routed`, `qid.direct`, `qid.routed.M2` | pass |
| rings | `qid.routed`, `qid.direct`, `qid.routed.M2` | pass: every arrival at R passed the ring checks or the status checks |
| outcome | `proof.request.valid` | answered `{}` |
| outcome | `proof.request.none` | refused `e.p.proofRequired` |
| outcome | `proof.request.wrongSig`, `.assertionMethod` | refused `e.p.proofInvalid` |
| outcome | `proof.request.foreignIssuer` | refused `e.p.identityMismatch` |
| outcome | `proof.request.expired` | refused `e.p.expired`; the same in both modes |
| outcome | `proof.set.*` in `warn` | all six answered `{ "wakeCapable": true }` |
| outcome | `proof.set.*` in `enforce` | refused: a wrong signature, another issuer, an old document, with the same codes; answered: no proof, `assertionMethod` |

**Observed, not judged.** In each run and each of the three `qid` cases:

- one ring at R in all;

- no ring in the ranges of the three wrong ids, and one ring for B's handle
  in the range of the predicted id;
- the wrong ids answered `{}`;
- the mediator counting `armed` three times and `rung` once;
- B's `wake/set` answer handed again when B connected anew (the same frame).

In the proof cases R saw no ring.

### Identities

| Identity | Size |
|---|---|
| test mediator M1, `did:peer:2` from `mediator-setup --protocol tsp` | 522 bytes: 110 for DID and keys, 206 for the DIDComm service, 120 for the authentication service, 86 for the TSP service |
| M2, set up with `http://127.1:7038/mediator/v1` | 506 bytes |
| R at M1 / at M2 | 850 / 828 bytes |
| production mediator, `deploy/mediator/did/did.jsonl` of `real-life-org/web-of-trust`, read there, not by the probe | 81 bytes |

M1's 522 bytes are over the gateway's 512 for `allowedTriggers` and the
`mediator` field. `--protocol tsp` writes DIDComm services, and the mediator
rings over DIDComm.

### When the mediator rings: from its source and tests

The rules come from the source at v0.66.0 ([`request.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs),
[`limits.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/limits.rs), [`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs)) and the mediator's
own end-to-end tests ([`wake.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs)). The probe does not measure them.
Earlier runs of this bench, with a judge review found too lenient, saw the
same. They are listed as observations, with that limit.

| Rule | Source and upstream test | Observed here earlier, not judged |
|---|---|---|
| a handle is held when the gateway resolves with a `DIDCommMessaging` service and `keyAgreement`; absence clears | `set.rs`; [`wake_set_holds_a_reachable_handle_and_absence_clears_it`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L285) | `wakeCapable: true` for R; cleared: `no_handle` |
| no account, no handle: nothing rings, the answer is the same | `request.rs` rule 1; [`no_handle_and_no_account_ring_nothing_and_answer_the_same`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L390) | `no_account`, `no_handle`, `{}` |
| delivered mail rings nothing | rule 2; [`delivered_or_foreign_mail_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L421) | collected and acknowledged mail: `armed` (the message is gone) |
| for a message whose envelope names no sender, holding the id is the binding | rule 3; [`anoncrypt_mail_rings_for_whoever_holds_its_id`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L460) | a DID that never logged in rang for the queue id of a message another party deposited (the guest case) |
| the access list decides by mode: in `explicit_deny` an entry refuses the requester, in `explicit_allow` an entry admits it ([`ops.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/affinidi-messaging-mediator-common/src/store/ops.rs#L88-L102)) | rule 4; [`a_blocked_requester_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L477) | in `explicit_deny`, `blocked` after the administrator's entry, set over DIDComm (over TSP its update was refused, `e.p.permissionDenied`) |
| an online device is not rung | rule 5; [`an_online_device_is_not_rung`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L500) | `online` |
| a message rings at most once; defaults per pair 1 a minute and 10 a day, per addressee one ring per 15 s and 30 an hour ([`defaults.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/affinidi-messaging-mediator-config/src/defaults.rs#L223-L229)) | rules 6, 7, `limits.rs`; [`the_rate_limits_hold`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L522) checks the minute limit and coalescing | `already_rung`, `rate_limited`, `coalesced`; 10/day and 30/h not run |
| mail older than 600 s rings nothing | rule 2; [`stale_mail_rings_nothing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L549) | `stale` after 610 s |
| a request ahead of its mail is held up to 120 s, within a capacity limit (`MAX_ARMED`, [`mod.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/mod.rs#L54-L68)) | arming; [`a_request_ahead_of_its_mail_rings_when_the_mail_arrives`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L596) checks the later mail | `armed`, then `rung` or `online` when stored |
| an unproven request is refused | [`an_unproven_request_is_refused`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L647) | judged here, `proof.request.*` |
| `tokenUnregistered` drops the handle, `notAllowed` stops ringing it | `ring.rs`; [`token_unregistered_drops_the_handle_and_not_allowed_stops_ringing`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-test-mediator/tests/e2e/wake.rs#L678) | not observed (needs the gateway) |

Two consequences for the app, from the source, supported by earlier
observations:

- **A ring can be lost while its ids are spent.** The mediator marks the
  named ids as rung before it checks the budget and sends
  ([`request.rs` rules 6, 7](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs#L322-L349)). The ring is a
  DIDComm message valid 300 s ([`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs#L101-L136)), and a
  gateway away longer gets nothing. A later request naming the same ids meets
  `already_rung`, as long as the earlier rules still hold. Once the mail is
  older than 600 s, `stale` comes first. Observed earlier: after 310 s
  `already_rung`, the receiver handed nothing on its return, and after 610 s
  `stale`.
- **A technical answer can wake like any message, and a repacked message is
  a new id.** A deposit followed by a request rings when every rule holds.
  That includes a `delivery-ack`, which travels as mail like any other. Each
  packing gives a new queue id, and a second request for it can meet the
  pair limit. Which deposits ask for a wake has to be decided above the
  wire. Observed in an unpublished intermediate state of this bench (local
  commit `263394f`, historical): a sealed `delivery-ack` rang its sender,
  and the same content packed twice was stored twice, with the second
  request `rate_limited`.

### The guest at a foreign mediator

Two local mediators, with no relay configured between them and none
observed. A's home is M1; B's is M2.

In `guest.peer2` and `guest.didkey`, A logs in at M1 and then at M2 under
the same connection DID. These are two recorded parties, `A@M1` and `A`,
each with its login, mediator and DID on record. A deposits for B at M2 and
asks M2. The same two statements as in the `qid` cases are judged at M2:
queue id and rings. The wrong ids, the rings per range and A's account at
M2 are observed. There are two identity forms:

- **`did:peer:2`**: the shared-connect form, 844 bytes, with a
  `tsp-mediator` service naming M1.
- **`did:key`**: derived from a carrier context for M2
  (`seedKeys(…).carrierContext(nonce, M2)`). The probe uses this same
  `did:key` at M1 as well. It does not show the library deriving a
  relationship for two different carriers.

In `guest.accountless`, G deposits for B at M2. F is a `did:peer:2` that is
not G and has no login at M2 on record. F names G's queue id in a request
without a session, first over TSP, while the id is still unspent, then as
authcrypted DIDComm: a second request naming the same queue id, with a
document id and proof of its own. Both go to M2's `/inbound`. The transport
logs each body exactly as sent. Sender and receiver are read from that body
(the TSP envelope; the JWE's sender and recipient key ids). Document id and
queue id are sealed inside it: they are details of the generated request.
Judged: B's queue id, and that every message R is handed passes the ring or
status checks.

Results, 18 December 2026, two full runs on restarted mediators:

| Case | Judged | Observed, not judged |
|---|---|---|
| `guest.peer2`, `guest.didkey` | queue id pass, rings pass | the same DID at both logins; A had no account at M2 before its login and has one after (role 0, `ACLS 0x159`, the compose's `GLOBAL_DEFAULT_ACL`); no ring for the three wrong ids, one ring for B's handle for the predicted id |
| `guest.accountless` | queue id pass, rings pass | over TSP: HTTP 401 and no ring in its range; over DIDComm: HTTP 200 and one ring for B's handle; F has no account at M2 afterwards; the answer to F's DIDComm request is not observed, because no receiving path is set up |

What was observed: one ring for B's handle in the range after F's DIDComm
request, and none in the range after its TSP request. That holding a TSP
message's queue id is enough to ring for it is the mediator's source
([`request.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs#L290-L294):
a stored envelope that names no sender binds by the id alone,
[lines 352–362](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/request.rs#L352-L362)).
It is not a judged result of this bench.

That the wire carries the guest case does not mean the app can: the
delivery adapter wants one carrier for both sides
(`lib/src/adapters/vti-mediator.ts`).

## Waking, part 2: the gateway (dev only)

`live-wake-gateway-probe.mjs` puts the real push gateway in place of the
test receiver R: `OpenVTC/vti-push-gateway` at commit
`a29632ade0a5467ee46479e56d9ff2964d869e61`, unchanged, built with
`cargo build --locked --release` in `rust:1.95-bookworm` and run on
`debian:bookworm-slim` (both pinned by digest, `test-gateway/Dockerfile`).
It runs with the dev echo sender (`GATEWAY_DEV_ECHO_SENDER=1`), no platform
credentials, and in open mode (`GATEWAY_ALLOWED_CONTROLLERS=*`). This is
part A of three: the setup, the gateway's login and reception, and the
echo, observed. Direct answers and their profile come in part B; the life
of a registration, restarts and the open mode in part C.

**Setup.** `test-gateway/docker-compose.yml` takes the mediator and Redis
of `test-mediator/` (same image and settings) under its own names, with
its own identity, and starts the gateway in the mediator's network
namespace. The mediator's DID names `http://127.1:7039` and it listens on
7039, so the same address reaches it from the gateway; `127.1` in a
separate gateway container would reach only that container. Mediator,
gateway and Redis are on an internal network only, with no way out. The
host reaches them through a separate relay (`ports`, `socat`), which
forwards `127.0.0.1:7039` and `127.0.0.1:8300` to the two fixed targets
`mediator:7039` (the mediator) and `mediator:8300` (the gateway's
`POST /trust-tasks`). The relay alone also sits on the `edge` network
that publishing a port needs. The gateway's metrics stay on its management
port `127.0.0.1:9300` inside the namespace. The probe checks the isolation
in each run: a connection from the gateway's namespace to `192.0.2.1:80`
(TEST-NET-1, never routed) fails with "Network is unreachable".

```sh
cd binding/test-gateway
# the setup of "A local test mediator" above, with
#   --public-url "http://127.1:7039/mediator/v1"
node identity.mjs "$(sed -n 's/^MEDIATOR_DID=//p' .env)" secrets/gateway-identity.json
docker compose up -d            # builds the gateway image the first time
cd ..
RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID="$(sed -n 's/^MEDIATOR_DID=//p' test-gateway/.env)" \
  node live-wake-gateway-probe.mjs   # DOCKER names docker if needed
docker compose -f test-gateway/docker-compose.yml down -v
```

`identity.mjs` writes the gateway's `GATEWAY_IDENTITY_FILE` (its
`src/identity.rs`): a `did:peer:2` whose `DIDCommMessaging` service names
the mediator's DID, with its Ed25519 and X25519 secrets as multibase
multicodec private keys (`ed25519-priv`, `x25519-priv`) under the ids its
DID document gives them. `test/wake-gateway.test.mjs` checks that the
secrets are the keys the DID names.

**Identities.**

| Identity | Size |
|---|---|
| the mediator MG, `did:peer:2`, `http://127.1:7039/mediator/v1` | 506 bytes, under the gateway's 512 for `allowedTriggers` entries and the `mediator` field |
| the gateway, `did:peer:2` with MG as its DIDComm service | 828 bytes (no limit applies to it) |
| the controller C, `did:key` | 56 bytes, under the 512 for `controllerVtaDid` |

**Judged** (`wake-judge.mjs`):

| Statement | Case | Evidence |
|---|---|---|
| The gateway is logged in at MG and acts on DIDComm it takes from there: a `push/provision` that C writes to the gateway's DID over its own socket at MG (and sends no other way) takes effect. C's `push/wake` posted over HTTP before it is refused with `permissionDenied`; one posted after it is delivered. Everything is bound together: the handle is the one the gateway's register answer (naming the gateway's DID) issued for controller C; the provision is the document judged (by its JCS key), written by C to the gateway's DID, for that handle, allowing C; both wakes are C's, for that handle, to the gateway, and each body posted is the document judged. | `gw.login` | C's two records: as `C@MG` the DIDComm frame written, with sender and recipient, as `C` each HTTP request with its body as written and the answer's body as received (`judgeEffect`) |
| B's `wake/set` has one answer after it, `wakeCapable: true`; the set sent under its id is the document judged (by its JCS key), and it names the gateway's DID and the handle the register answer issued. | `gw.echo` | B's record (`judgeOutcome`, as in part 1) and C's register exchange (`judgeSetIssued`) |

The judges read every document from the bytes recorded, not from notes
about them: each HTTP body as written to the gateway's endpoint, and each
document as packed for DIDComm or TSP. The recorder serializes a document
once, before its first wait, and packs and records that same text. A
request the judge cannot read (a sealed body) leaves the statement open.
Only the mediator's own logins are skipped, at its origin and at exactly
those two paths. Every judge works on a deep copy of its input, taken when
it is called (`judge` in `wake-judge.mjs`). A provision sent any other way than the one DIDComm frame
also leaves it open, whatever the request was labelled.

The provision is the evidence because only the gateway can open it (its
X25519 secret) and it reaches the gateway only through its queue at MG. A
started listener is not evidence. The probe waits for the gateway's
provision counter to rise before the second wake; that counter is
diagnostic and not part of the judgement.

**Observed, with limits, not judged.** In `gw.echo`, C registers a
handle over HTTP (`fcm`, a made-up token), provisions it for MG, and B
sets it at MG. A deposits for B and asks MG to wake B. The probe then
reads the gateway's log for lines of the echo sender until one appears
after A's request was written to its socket, and for a quiet period after
that. Every echo line of the case is printed, before and after that
moment, with its time relative to it. A log that could not be read is
reported as such, never as zero lines (`readLog`, `echoReport`).

- The echo logs only `platform`, `mediator` and `count`, with `count` 0
  when absent. It logs no handle, no `v` and no document id, and it reports
  every wake as delivered (`src/sender.rs`). Which handle a line belongs to
  cannot be seen. What a device would get is derived from the source, not
  observed: the gateway passes on `v`, `mediator`, and `count` and
  `urgency` when the ring carries them (`src/api.rs`). MG puts `urgency` in
  the ring when the request names it and never writes `count`.
- The window starts when the frame carrying A's request is written on its
  socket and is bounded by the probe's waiting. Docker's receive time of a
  log line and the probe's clock are the same host clock. Lines of other
  wakes are not filtered out; each case uses fresh parties and handles.
- MG's ring counters and the gateway's counters are printed per case.
- MG's log is read for deliveries it refused because the recipient does
  not accept forwarded messages (a log that could not be read is reported
  as such). The gateway answers over DIDComm, in a forward, and the
  parties of this bench cannot receive that answer either. That is why no
  trust ping is used to show reception.

**Results**, 19 December 2026, three runs with the same results (the last two on freshly started containers; the last with the isolated network and the bindings above):

| Case | Judged | Observed, not judged |
|---|---|---|
| `gw.login` | effect pass | the connection to `192.0.2.1:80` refused, "Network is unreachable" (last run); register answered with a handle and the gateway's DID; the wake before the provision `trust-task-error/0.6` `permissionDenied`, after it `push/wake/0.2#response` `delivered`; no answer carries a proof; MG logged one refused forward (the gateway's answer to C, by its time); the gateway's account at MG present with the compose's default ACL |
| `gw.echo` | set pass | no echo line before A's request; one after it (+61 ms and +58 ms after the request was handed to the socket library, +7 ms after its frame was written): `platform fcm`, `mediator` MG's DID, `count 0`; MG counted the request `rung` and the ring `sent`, not `answered`; the gateway counted one wake `delivered`; MG logged one refused forward in the window |

**The way back, from the source.** The gateway's answer to a ring does
not reach MG's wake handling in this topology. The gateway's messaging
service sends every answer as a forward through the mediator of its
profile, with the original sender as `next`
([gateway `src/didcomm.rs`](https://github.com/OpenVTC/vti-push-gateway/blob/a29632ade0a5467ee46479e56d9ff2964d869e61/src/didcomm.rs#L51-L89),
[`affinidi-messaging-didcomm-service` 0.39.0 `transport.rs`](https://github.com/affinidi/affinidi-tdk-rs/blob/62aa48116fe13605267a707da4257a9bc8011fd6/crates/messaging/affinidi-messaging-didcomm-service/src/transport.rs#L61-L100)).
For a ring the sender is MG itself, so `next` is MG's DID. For a local
next hop, MG checks `RECEIVE_FORWARDED` on the account of that DID
([`routing.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/messages/protocols/routing.rs#L776-L806)),
and the account of the mediator's own DID is created with
`DENY_ALL,LOCAL,BLOCKED`, whatever `GLOBAL_DEFAULT_ACL` says
([`server.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/server.rs#L1926-L1940)).
MG refuses the forward, so it never learns `tokenUnregistered` or
`permissionDenied` (the gateway's answer for not allowed), which the model
counts on ([`ring.rs`](https://github.com/affinidi/affinidi-messaging-mediator/blob/v0.66.0/crates/affinidi-messaging-mediator/src/wake/ring.rs#L165-L244)).
What the bench saw fits that: one refused forward after the ring, and the
ring counted `sent`, never `answered`. That refusal is matched to the
answer only by its time; MG does not log the next hop. Part C measures
the way back (B4). In `gw.login` the refused forward is the gateway's
answer to C, whose account has no `RECEIVE_FORWARDED` under the
compose's default ACL.

### Part B: the gateway's own answers (G2, G3)

`gw.answers` and `gw.notallowed` post C's requests straight to the
gateway's `POST /trust-tasks` and judge each answer as received
(`judgeAnswer`). The judge reads the request from the body as posted and
the answer from the body as received. The answer has to be the one answer
threaded to the request, and the only answer with that thread in the
case. It needs HTTP 200, and its id may not be used by another document
of the case. The same rule judges every gateway answer that another
statement rests on: the registration a handle comes from, the provision
G3 needs, and the two wakes of `gw.login`. It is checked against the gateway's answer
profile (`checkAnswer` in `wake-check.mjs`), which keeps success and error
apart:

- **Success:** the task's `#response` (`push/register/0.2`,
  `push/provision/0.2`, `push/wake/0.2`, framework 0.5) against the
  registry's response schema.
- **Error:** `trust-task-error/0.6` against its schema (framework 0.6),
  with the code expected and `inResponseTo` naming the request's id and
  type.
- **Both:** members `id`, `type`, `threadId` (the request's id),
  `issuedAt`, `payload`, and no others. In particular there is no `proof`:
  trust-tasks-rs 0.41.2 writes unsigned answers. It sets `issuer` (the
  gateway's DID) and `recipient` (the request's issuer) each on its own
  (`respond_with`, `reject_with`). The profile allows them only when the
  request named an issuer, and requires both then. That they come
  together holds for the requests chosen here, each of which names an
  issuer or none. The answer's id is not the request's.
- **Results:** a registration names the gateway's DID; a provision returns
  the handle and the allowlist as asked, duplicates removed in order; a
  wake is `delivered`.

The schemas are fixed copies from the registry at `c0444b80`
(`wake-schemas/`, hashes in `MANIFEST.json`); every invalid example of
the registry is refused.

| Statement | Request | Expected |
|---|---|---|
| G2 | `push/register`, `fcm` | success |
| G2 | `push/register`, a token with a space | error `malformedRequest` |
| G2 | `push/provision` by the controller, allowlist with a duplicate | success |
| G2 | `push/provision` by another DID | error `permissionDenied` |
| G2 | `push/wake` by an allowed trigger | success, `delivered` |
| G2 | `push/wake` without a proof | error `proofRequired` |
| G3 | `push/wake`, validly signed by a DID not on the allowlist, after the provision of that handle for C alone took effect (its answer in the profile, posted before; otherwise open) | error `permissionDenied` |

That nothing is handed over after the refusal in G3 is observed: the echo
lines after the request was written are printed, with the limits of
part A.

**Results**, 19 December 2026, freshly started containers: all seven
passed, and no echo line followed the G3 request.

**Where the gateway differs from the registry and its README** (registry
`c0444b80`, gateway `a29632a`):

- Errors are `trust-task-error/0.6`; the gateway's README says
  `trust-task-error/0.1`.
- No answer carries a proof. The registry makes a proof RECOMMENDED for
  the push tasks and for errors.
- The gateway refuses with the framework's codes (`permissionDenied`,
  `malformedRequest`). The registry declares task codes for these cases:
  `push/wake:notAllowed`, `push/provision:notController`,
  `push/register:invalidRegistration`. The mediator reads both forms for
  not allowed (`ring.rs`, `verdict`).
- `push/register/0.2` declares `issuedAt` REQUIRED. The gateway answered
  registrations without it.

### Part C1: the way back of the gateway's answers (B4, B4b)

The gateway answers a ring over DIDComm. Its messaging service sends the
answer as a forward to MG whose next hop is MG's own DID (see "The way
back, from the source" above). Part C1 measures what MG does with that
answer in two variants of `test-gateway/`, each on freshly started
containers:

- **Production profile:** `docker-compose.yml` alone, relay mode `blind`.
- **`rewrap`:** with `-f rewrap.yml`, which sets
  `PROCESSOR_FORWARDING_RELAY_MODE=rewrap` and
  `PROCESSOR_FORWARDING_RELAY_TRUSTED_MEDIATORS` to the gateway's DID
  alone. `.env` names the DID as `GATEWAY_DID`.

The probe reads the variant from the environment MG was started with
(`docker inspect`) and prints it first. Every case of parts A and B ran
in both variants as well.

All of this is observed, not judged, except the queue id in `ret.tsp`.
The counters are MG's `wake_rings_total` and `wake_requests_total` per
outcome, taken as the difference across each step; they are aggregates.
The wake record is MG's `WAKE_HANDLES` entry for B, read from Redis.
After each answer the probe waits 16 s, longer than MG's one ring per
15 s per addressee, and then lets a new sender A2 deposit and ask again.
A counter reading that failed makes its difference "not measured", never
zeros or totals. A rise the probe waits for starts from a valid reading
taken before the act (`counterRise`); a series missing from a valid
reading counts as 0, but a failed reading is no value, and without a
valid start the observation is "not measured". A wait that ends without its event is printed as "timed
out", and the answer it waited for is not claimed. In `ret.tsp` the probe
waits, bounded, for MG to hold the deposit before B collects; if it is
still absent when the wait ends, the queue id statement is open.

- `ret.delivered`: the gateway, with MG on the allowlist, answers
  `delivered`.
- `ret.not_allowed`: the gateway, with MG not on the allowlist, answers
  `permissionDenied`.
- `ret.token`: a test responder T stands in as gateway. T is marked as
  such and is not the gateway. It answers `tokenUnregistered` and sends
  the answer exactly as the gateway's service does
  (`Party.forwardTask`). Under `rewrap`, T is not on the trusted list, so
  this case is the negative control there.
- `ret.tsp`: counter-checks of TSP relays. An authenticated routed
  deposit from A to B is judged by its queue id, as in part 1. An
  anonymous routed TSP message, posted by F to `/inbound` without a
  session, is observed.

**Results**, 19 December 2026, two runs per variant with the same results:

| Case | Production profile (`blind`) | `rewrap`, trusted: the gateway's DID |
|---|---|---|
| `ret.delivered` | sent 1, answered 0; MG logged 1 refused forward; record kept; next request rung | sent 1, **answered 1**; no refused forward; record kept; next request rung (answered again) |
| `ret.not_allowed` | sent 1, not_allowed 0; 1 refused forward; record `notAllowed: false`; next request **rung again** | sent 1, **not_allowed 1**; record `notAllowed: true`; next request `gateway_refused`, **no ring** |
| `ret.token` (T) | sent 1, token_unregistered 0; T got `e.p.delivery.refused`; record kept; next request rung | negative control: sent 1, token_unregistered 0; T got `e.p.authorization.relay.untrusted_peer`; record kept; next request rung |
| `ret.tsp`, authenticated routed deposit | queue id pass | queue id pass |
| `ret.tsp`, anonymous routed TSP via `/inbound` | HTTP 200, stored for B | **HTTP 403, not stored** |
| parts A and B | 10 of 10 judged statements pass | 10 of 10 pass; `gw.login` still logs 1 refused forward (the gateway's answer to C, a client account) |

What this shows, within its limits:

- **Production profile:** no answer of the gateway reaches MG's wake
  handling. MG keeps ringing a handle the gateway refuses.
- **`rewrap` with the gateway trusted:** the answers `delivered` and
  `permissionDenied` reach it. After `permissionDenied`, MG stops ringing
  until the account sets a handle again.
- **The trusted list also governs TSP.** Filling it refuses anonymous
  routed TSP messages that were accepted before (`tsp.rs`: the list
  always applies to unauthenticated routed TSP).
- **Answers to client accounts:** `rewrap` does not change the gateway's
  answers to client accounts. Those still fail on the client's missing
  `RECEIVE_FORWARDED`.

**Not measured:**

- **`tokenUnregistered` under `rewrap` as a positive case.** It would
  need T on the trusted list, which is a further variant.
- **Delivery between mediators.** Relaying to another mediator needs
  https or wss to a routable or allow-listed address; the local test
  mediators speak plain HTTP. The source says that with `rewrap` both
  mediators of a pair must use it (the mediator's `relay_mode`
  documentation).
- **Load and timing.** Each case rang once. The counters are aggregates
  over a fresh mediator with one case running at a time.

### Part C2: the life of a registration and restarts (B1, B3, B3b)

The cases `life.*` and `restart.*` run with the sweep TTL set to 60 s.
`GATEWAY_UNPROVISIONED_TTL_SECS=60` at `docker compose up`; the default
stays 3600. The gateway sweeps every 60 s. `restart.*` stops the gateway
container with a signal, starts it again, and waits for its "up" line.
With `-f store.yml`, the handle registry is durable:

- `GATEWAY_STORE_FILE` lives in `test-gateway/state/`, which outlives the
  container.
- It is encrypted under `secrets/gateway-store.key`, made with the
  gateway's own `store-keygen`:
  `docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/secrets:/out" rltp-test-gateway:a29632a store-keygen /out/gateway-store.key`.
- The identity stays the same.

Before the first start with `store.yml`, create `test-gateway/state/` as
the user the gateway runs as (`mkdir -p test-gateway/state`). Docker would
otherwise create the directory as root, and the gateway could not write
to it.

The probe reads both settings from the gateway's environment; an
environment that cannot be read is unknown, not a gateway without a
store. The TTL counts only as a decimal integer. The restart cases stop
the gateway, and `restart.rollback` rewinds its whole registry. They run
only when selected by name (`CASES=restart…`), on this disposable local
gateway, and never in an unfiltered run. They are:

- `restart.nostore`, without a store;
- `restart.store` and `restart.rollback`, with one.

`restart.rollback` changes the whole registry, not only its own entries.
Run it only on this disposable gateway, and afterwards
`docker compose down -v` and `rm -f test-gateway/state/gateway-store.json`.
`down -v` removes Docker's volumes, but not the host file the store is
mounted from. Before it writes, it checks that the host file
is the gateway's store: `docker inspect` must show the store's directory
mounted from `test-gateway/state/`; otherwise nothing is written. Each
replacement keeps the store as it was after a checked stop, writes, and
starts. After the measurement the newer registry is put back the same
way, also when the measurement in between stops early (`withRestore`). If
that fails, the probe says so in a warning that asks for both steps.

Every stop goes through one checked operation (`stopGateway`): the kill
must succeed before anything waits, the wait must end with an exit code,
and the container must report that it is stopped. Without that, nothing
is written or started, and the observation is not measured.

Whether the gateway holds a handle is read by an **existence probe**: the
controller provisions the handle with the list it should hold. A held
handle with that list unchanged is answered as provisioned and spends
nothing (`api.rs`). A handle the gateway does not hold is answered
`taskFailed`. These answers are judged with G2's rule (`judgeAnswer`), so
each statement below is judged. What MG does is observed with its
counters and wake records, as in C1.

**B1, a registration's life (`life.sweep`, judged).** Three handles are
registered together:

- one never provisioned;
- one provisioned with MG and then emptied;
- one provisioned with MG.

The probe waits for the gateway's log line of a sweep that drops handles.
In every run the first such sweep came about 118 s after the
registrations and dropped 2. After it, the never-provisioned and the
emptied handle are gone (`taskFailed`), and the provisioned one is held.
One more sweep period (61 s) later it is still held. This agrees with the
source: the sweeper removes only handles whose list is empty, measured
from registration (`store.rs` `sweep_unprovisioned`). **A provisioned
handle does not disappear on its own.** There is no public deletion
operation, and no automatic expiry while its list is not empty. Two
things remove it:

- emptying its list, after which the next sweep removes it once it is
  older than the TTL;
- a push service answering that the token is permanently unregistered:
  the gateway then drops the handle (`api.rs`, `PermanentlyUnregistered`).
  The echo sender never answers that.

The run shows this for two sweep periods; the rest comes from the source.

Each judged statement rests on preconditions that are themselves judged
(`judgeHeld`). The registration and the provisions before the probe must
pass G2's rule, and the recorded facts must be shown:
- a sweep that dropped handles after the tested registrations had aged
  past the known TTL; earlier drops, for instance of another run's
  handles, do not count, and an unknown TTL means no sweep;
- a restart: docker's stop and start succeeded, both start times are
  known and differ, and the gateway said it was up. A gateway whose
  environment cannot be read gets no restart, and its statement is open;
- the times waited. If one is missing, the statement is open.
A handle not held is read as `taskFailed` with the message "unknown
handle"; a rate limit also gives `taskFailed`, so the code alone is not
enough.

MG accepts a `wake/set` naming the swept handle: the record is present.
On the next request MG rings it, and the gateway counts the wake as an
unknown handle:

- **production:** MG counts the ring only as `sent`, and the next request
  rings again;
- **`rewrap`:** MG counts the answer (`taskFailed`) as `answered`, keeps
  the handle, and the next request rings again.

Neither profile lets MG notice a lost handle.

**B3, restarts (`restart.*`, judged where stated).**

| Store | Restart | Result |
|---|---|---|
| none | clean (SIGINT) | the handle is gone (judged); MG still holds it and rings it; production: `sent` only; `rewrap`: `answered` (taskFailed), the handle kept, the next request rings again |
| durable | clean (SIGINT) | held (judged); the log says it loaded the snapshot |
| durable | crash (SIGKILL), 2 s after the provision | held (judged) |
| durable | crash right after the provision | observed: lost (`taskFailed`). The snapshot is written at most once a second (`GATEWAY_SNAPSHOT_FLUSH_MS`) |

The judged statements of B3 show that the handle **exists** after the
restart, nothing more. The existence probe is itself a provision, so it
could restore an allowlist that had been lost. Whether an allowlist
survived is read only in `restart.rollback`, by a wake and before any
write.

**B3b, counter-flows (`restart.rollback`, `life.flows`, `life.d3`, observed).**
Each answer named in an observation is read by G2's rule
(`classifyAnswer`); an answer that is none of the expected ones is "not
measured".

- **An older snapshot put back:** the gateway loads it without complaint.
  A handle's newer allowlist is gone: C's wake, allowed only in the newer
  state and sent before any write, is answered `permissionDenied`. A handle registered after the
  snapshot is unknown (`taskFailed`). The store has no protection against
  rollback.
- **A handle the gateway never issued:** MG accepts it in `wake/set`; the
  record is present.
- **The allowlist restored at the gateway, without a new `wake/set`:**
  - production: MG never learned the refusal, so the next request rings;
  - `rewrap`: MG marked the handle `notAllowed` and answers the next
    request `gateway_refused` without ringing, until the account sets a
    handle again.
- **A late `wake/set` after the clear:** the record is absent after the
  clear and present again after the earlier-signed set. MG keeps no
  generation; the later write wins.
- **D3, one handle on three accounts, deregistering:**
  - complete: each account cleared, the handle emptied. All three records
    are absent, and a request is `no_handle`;
  - interrupted after the first account: the other two still hold the
    handle, and a request for one of them rings. The gateway delivers it,
    because the handle is still provisioned.

**Not measured:** a late refusal arriving after the same handle was set
again. The gateway answers at once, and a delayed answerer would need a
further trusted relay. From the source, MG matches an answer by thread,
gateway and handle, not by generation (`ring.rs` `receive_answer`), so
such a refusal would mark the newer setting `notAllowed`.

### Part C3: channel change, open mode, the limit per channel, Web Push hosts (B2, B5, B5b, B6)

The run uses `GATEWAY_UNPROVISIONED_TTL_SECS=60` and
`GATEWAY_WEBPUSH_ALLOWED_HOSTS=@default,push.example.org` at
`docker compose up`; the defaults are 3600 and `@default`. The probe reads
the allowed hosts from the gateway's environment. Statements are judged
with `judgeHeld`: G2's rule with the expectation stated, after shown
preconditions.

**B2, channel change (`chan.rotate`, observed).** C registers a new handle
under the same controller, as a new token would, provisions it with MG,
and B sets it at MG.
- MG then holds only the new handle.
- The gateway still holds the old one. Register 0.2 says rotation is the
  deletion path and that the gateway SHOULD drop the superseded
  registration. This gateway cannot tell that a registration supersedes
  another, so the old one stays until its list is emptied (B1). The
  existence probe is a provision with the old list, so it shows that the
  old handle exists; it could itself have restored that list.
- The interrupted change is staged with a second account that still has
  the old handle set at MG. MG rings it, and the gateway delivers it.

**B5, open mode (`open.foreign`, judged).** The gateway starts with the
warning "OPEN MODE: any controller VTA may register handles here". It
logs the limits that still apply: 100 000 handles, 4 per token, 4096 per
controller; register 5/s burst 20, per DID 20/s burst 60, HTTP per IP
10/s burst 40. A foreign controller F, a fresh `did:key`, registers a
handle, provisions it with itself as trigger, and wakes it: delivered.
Anyone can thus have the gateway deliver pushes to a token they hold.
The limits were only read from the log, not run up against.

**B5b, four handles per token (`limit.token`, judged).**
- Two controllers register four handles on one token; three are
  provisioned.
- A fifth registration on the token, by a third controller, is refused:
  `taskFailed`, "too many handles for this push token".
- After the fourth handle is provisioned and emptied, a registration is
  still refused before the sweep (observed).
- The judged statement rests on these preconditions, each checked by G2's
  rule in its own controller's record:
  - the four registrations, all with distinct handles;
  - the provisions and the emptying;
  - a sweep after both the expiry and the emptying (`qualifyingSweep`
    with a time it must not precede);
  - the emptied handle answering "unknown handle".

  A registration on the token after them is answered with a handle.
- The limit counts across controllers. Handles left behind on a channel
  block it until they are emptied and swept.

**B6, Web Push hosts (`hosts.webpush`, judged).** Each case is a Web Push
registration with a synthetic endpoint:
- `https://push.example.org/x` with a P-256 key (65 bytes) and a 16-byte
  `auth` is answered with a handle, given that host is on the list (a
  precondition read from the environment);
- a host not on the list is refused (`malformedRequest`);
- a URL without keys is refused (`malformedRequest`).

A wake for the allowed handle is delivered by the echo sender, observed;
no push is sent, and the runtime network has no way out. Real UnifiedPush
delivery is not measured.

## A pickup key of its own: `messaging/mux/grant` (dev only)

`live-mux-grant-probe.mjs` asks whether one relationship account can have a
pickup key of its own, on one device, that looks for the account's mail
without the account's keys, and what that key can do besides. It uses DID
multiplexing of mediator 0.66.0 (`docs/multiplexing.md` there) the other way
round: not one key for many accounts, but for each account A a fresh
`did:key` A' that shares nothing with the root, and that A grants the scope
`pickup` alone (a `muxGrant` statement signed by A, presented by A' with
`messaging/mux/grant/0.1`). A and B are two accounts of one person (one root,
two carrier nonces, as the app derives them); B has its own B'. Every party
signs in on its own, with its own token and its own connections.

It runs only against the local test mediator with multiplexing on, a project
of its own beside the plain one (no shared container, network or port):

```sh
cd binding/test-mediator
# the setup of "A local test mediator" above, into setup-mux/, secrets-mux/ and
# .env-mux, with --public-url "http://127.0.0.1:7041/mediator/v1"
docker compose -p mediator-test-mux --env-file .env-mux -f docker-compose.yml -f mux.yml up -d
cd ..
RLTP_LIVE_MEDIATOR=1 MEDIATOR_DID="$(sed -n 's/^MEDIATOR_DID=//p' test-mediator/.env-mux)" \
  node live-mux-grant-probe.mjs    # DOCKER names docker if needed; STEPS=1,…,8 selects; MUTATE=ack
cd test-mediator
docker compose -p mediator-test-mux --env-file .env-mux -f docker-compose.yml -f mux.yml down -v
```

`mux.yml` changes one setting of the production profile:
`LIMIT_MUX_ENABLED=true` (code default off). Multiplexing also needs live
streaming, which is on as in production.

**How it judges.** The probe judges nothing itself. Each step collects its
evidence and hands it to the step's judge in `mux-grant.mjs` (`step1` to
`step8`), which `test/mux-grant.test.mjs` drives offline.
- Every observation is yes, no or open. Yes: the mediator's complete answer
  shows it. No: the mediator refused explicitly (a problem report with a 4xx
  status, a refusal code in a Trust Task answer), or a complete reading
  shows the absence. Open: anything else, with its reason (a timeout, a
  silence, a broken connection, a 5xx, an unreadable or unthreaded answer).
- A refusal counts only with the code the statement names; another code is
  open.
- Every HTTP request (the sign-in included) and every WebSocket handshake
  has a deadline of `ANSWER_MS` (5 s).
- A statement is open where one of its preconditions was not shown: the
  seeding (exactly the deposits asked for, each confirmed under its own
  id), the socket standing (opened, the subprotocol selected, `ready` for a
  mux socket, and not closed in a record taken after the answer the
  statement rests on; closed or unknown is open), the socket carrying the
  account, and the controls named at each statement. An open statement shows
  in the exit code (3).
- Ids are compared as sets, with a duplicate check, never by counts. "Still
  there" means every confirmed id is in the owner's complete fetch; "gone"
  means not one is; "handed" means the ids that came on that socket. A fetch
  with an item addressed to anyone else is no reference.
- One exception, A's own socket (5.1): the mediator documents at-least-once
  delivery there (`tasks/websocket_streaming.rs`, module comment: enabling
  live delivery redelivers what is stored). 5.1 passes where every
  confirmed id came at least once and no other id came. It fails where a
  confirmed id is missing while others came, or where a foreign id came. It
  is open where nothing came. Duplicates are counted per id and named; they
  do not decide.
- The offline tests take each site's evidence away (it must turn open, and
  only the statements resting on it) and falsify each site's observation (it
  must fail).

`MUTATE=ack` is the counter-run: A''s grant carries `delete` as well and A'
acknowledges what it collected; the delete step and the presence step must
then fail.

### Results

23 December 2026, local test mediator 0.66.0 (the image of
`test-mediator/docker-compose.yml` with `mux.yml`), freshly started before
each run. Full run: 49 statements judged, 49 passed. Counter-run `MUTATE=ack`: 3.4 and 3.12 failed (A' deleted the
target; 3 of 3 confirmed ids missing), 5.1 and 5.3 open because their
precondition, all confirmed ids there at the start of step 5, was not
shown; exit 1.

| Question | Result |
|---|---|
| Set up a pickup key | A signs `muxGrant` (issuer A, audience the mediator, principal A', scope `["pickup"]`, `iat`/`exp`, `eddsa-jcs-2022` proof with A's authentication key). A' opens a WebSocket with the subprotocol `didcomm-mux` (echoed) and is sent `ready`. It posts the grant as a Trust Task over HTTP and reads the answer (`stored`) from its own inbox. Its socket is then sent `attached` naming A, reason `grant`, scope exactly `["pickup"]`. A's keys are used for the signature alone. |
| Status of A over A' | Over HTTP with A''s token while A''s mux socket is open: a `status` for A, 0 before any deposit, 3 after 3 confirmed deposits, each equal to A's own complete fetch around it. In a second session of A' without a mux socket: refused, `e.p.authorization.did.session_mismatch`. On connect the mediator pushed a status for A unasked, in 20 of 20 rounds. |
| Collect A's mail | Yes: a `delivery-request` naming A handed exactly the 3 confirmed ids. A''s own `/fetch` held nothing addressed to A. |
| Delete, acknowledge | `DELETE /delete` of a confirmed id of A: named as failed, `w.m.database.message.delete.not_found`. `messages-received` naming the other confirmed ids: answered with a status of A' itself. Afterwards all 3 confirmed ids were still in A's fetch. |
| Send in A's name | Frames signed by A (direct and routed) posted on A''s session: refused, `e.p.authorization.did.session_mismatch`. Neither reached the recipient's inbox. |
| Another account | A' asking status or delivery for B, and B' for A: refused, `e.p.authorization.did.session_mismatch`. The control, B' asking for B on the same session, was answered. |
| Open the envelope | A frame A' collected (927 bytes, its receiver in the clear is A, its id the SHA-256 of its text): A's key opened it (600 bytes of payload), A''s key failed (`invalid tag`). |
| A at the same time | A signed in anew and opened its own socket (`didcomm`). A' was sent `detached` (`superseded`) and still got A's status, equal to A's own count (3 frames and 1 notice). After A's socket closed, A' was sent `attached` (`reactivated`). Nothing of A's was pushed to A' while A was online. A's new sign-in left one notice in A's inbox (`grantsPresent`), which A''s status counts. After A's own acknowledgement none of the confirmed ids was there, and A''s status followed (1). |
| A's own socket (5.1) | A's socket was handed every confirmed id and nothing else: each of the 3 twice (6 frames), all after its `live-delivery-change`. This is the at-least-once delivery the source documents: enabling live delivery redelivers what is stored (`tasks/websocket_streaming.rs`, module comment). |
| The `tsp-mux` drain | A' opening a `tsp-mux` socket (A offline, its `didcomm-mux` socket closed, 2 confirmed deposits waiting) was handed exactly those 2 ids, once each, unasked. It was also handed 2 frames addressed to A' and from the mediator. None was unreadable. Afterwards both ids were still there. |
| Lifetime, quota | `ready` names `maxGrantLifetimeSeconds` 2592000 (30 days). 30 days: stored; one second more: refused, `messaging/mux:lifetimeTooLong`. 17 grants on one account in one request: the first 16 stored, the 17th refused, `messaging/mux/grant:didQuota`. A later grant to the same principal replaced the earlier one. |
| Expiry | A grant of 70 s: status answered before the expiry, refused after it (`session_mismatch`, on a new mux socket that stood). The socket open across the expiry was sent no `detached` within the probe's wait. |
| Revocation by A | On a new mux socket of A' that stood and carried A: status answered; `messaging/mux/revoke` (`as: member`) named the grant; A' was sent `detached` (`revokedByMember`); status and delivery for A refused (`session_mismatch`) with the socket still open; the same statement presented again refused, `messaging/mux/grant:replayed`. |
| What is stored | Redis hashes `MUX_DID:<hash of member>` and sorted sets `MUX_PRINCIPAL:<hash of principal>`. A grant record holds: grant id, member DID and hash, principal DID and hash, signing key id and fingerprint, epoch, scope, `iat`, `exp`, state, state change, and the signed statement. The records of A and B shared no identifier; they shared the second the statements were signed (`proof.created`). |

Cost, same run, 20 each, median over the samples answered with the right
count (all 20 in each row), bytes of the probe's own TCP sockets (HTTP and
WebSocket framing, no TCP/IP, no TLS):

| Look | Time | Bytes out / in |
|---|---|---|
| status of A over A', valid token, mux socket open | 9.5 ms | 3079 / 4072 |
| control: the pickup key's own status, same session | 9.9 ms | 3079 / 4072 |
| control: an account's own status with its token, no socket (#440's setting) | 10.6 ms | 3079 / 4072 |
| whole round: sign-in of A', mux socket until `attached`, status, close | 45.8 ms (`attached` after 34.1 ms, status after 45.0 ms) | 6666 / 20867 |

The mediator here is a `did:peer:2` of 506 bytes, which every event names
several times; the production mediator's DID is 81 bytes.

Not measured: a grant presented by A instead of A'; `grantsExpiring`
notices; how long after the expiry the mediator sends `detached`; whether
the `delivery-request` and the drain change how long a message is kept (the
source records both as handed over; `LIMIT_DELIVERED_EXPIRY_SECONDS` is 0
here); radio and TLS; a phone; a mediator on another machine; the network
level (the parties ran from one address at nearly the same time).
