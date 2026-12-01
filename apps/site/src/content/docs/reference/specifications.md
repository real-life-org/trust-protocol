---
title: Specifications
description: Every RLTP document, and the artifacts beside them.
specs: [encounter-layer, identity-layer, delivery-contract, access-layer, membership-tasks, trust-layer, message-tasks, personhood-predicates, replication-contract, adapter-vti-mediator, succession]
---

The normative documents live in
[`spec/`](https://github.com/real-life-org/trust-protocol/tree/main/spec) and
render on GitHub with headings and anchors. Schemas, contexts and vectors sit
beside them. The texts are frozen at the version named here and are brought
up to date one flow at a time. Where the model behind a document is planned to
change, the table links a direction note: it says where the model is heading
and what is open, and it is not normative.

<!-- spec-status -->
What holds, part by part, is in [`spec/status.json`](https://github.com/real-life-org/trust-protocol/blob/main/spec/status.json) and at the top of each document. Where a specification text and the library disagree, the library with its vectors and flows holds until the text is brought up to date.

| Document | Role | Version | State |
|---|---|---|---|
| [Identity Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/identity-layer.md) | Layer 1 | 0.55.0-draft | Partly built; direction changed ([direction](https://github.com/real-life-org/trust-protocol/blob/main/spec/direction/identity.md)) |
| [Encounter Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/encounter-layer.md) | Layer 2 | 0.32.0-draft | Built; its ceremony is superseded in the app |
| [Trust Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/trust-layer.md) | Layer 3 | 0.31.0-draft | Built, with the gaps listed |
| [Access Layer](https://github.com/real-life-org/trust-protocol/blob/main/spec/access-layer.md) | Layer 4 | 0.58.0-draft | Mostly not built; the stage-1 group log is built ([direction](https://github.com/real-life-org/trust-protocol/blob/main/spec/direction/groups.md)) |
| [Membership Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/membership-tasks.md) | Layer 4, transport of membership changes | 0.21.1-draft | Mostly built; one part built differently, two in part |
| [Message Tasks](https://github.com/real-life-org/trust-protocol/blob/main/spec/message-tasks.md) | Layer 3, direct messages and the block | 0.2.0-draft | Partly built |
| [Delivery Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/delivery-contract.md) | Service behind a port | 0.85.2-draft | Built, with the gaps listed |
| [VTI mediator adapter](https://github.com/real-life-org/trust-protocol/blob/main/spec/adapter-vti-mediator.md) | Delivery profile | 0.30.0-draft | Built, with the differences and gaps listed |
| [Replication Contract](https://github.com/real-life-org/trust-protocol/blob/main/spec/replication-contract.md) | Service behind a port | 0.26.0-draft | Not built as a contract; parts used by the group log |
| [Personhood Predicates](https://github.com/real-life-org/trust-protocol/blob/main/spec/personhood-predicates.md) | Cross-cutting | 0.12.0-draft | Not verified |
| [Succession](https://github.com/real-life-org/trust-protocol/blob/main/spec/succession.md) | Cross-cutting | 0.2.0-draft | Parked; direction changed ([direction](https://github.com/real-life-org/trust-protocol/blob/main/spec/direction/identity.md)) |
<!-- /spec-status -->

- [Schemas](https://github.com/real-life-org/trust-protocol/tree/main/schemas): normative JSON Schemas for every wire artifact
- [Contexts](https://github.com/real-life-org/trust-protocol/tree/main/contexts): the pinned RLTP JSON-LD context
- [Vectors](https://github.com/real-life-org/trust-protocol/tree/main/vectors): deterministic test vectors
- [Ceremonies](https://github.com/real-life-org/trust-protocol/tree/main/interop/ceremonies): RLTP ceremonies in the DTGWG ceremony-definition format
- [Term register](/terms/rltp.skos.jsonld): the concept scheme, SKOS
