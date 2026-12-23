# Agent Instructions for `trust-protocol`

## What This Repository Is

`trust-protocol` is the **public, openly licensed home** (spec text
CC BY 4.0, code Apache-2.0) of the **Real Life Trust Protocol (RLTP)**: a
decentralized trust protocol rooted in encounters between people,
published by the
[Real Life Organisation](https://real-life.org).

It holds four things:

- the **specification**: layer documents, normative JSON Schemas, JSON-LD
  contexts, test vectors, must-fail fixtures, a conformance runner, the
  term register, and the ceremony definitions for interoperability;
- the **reference library** `@real-life/trust-protocol` under `lib/`,
  published to npm, which reproduces the vectors byte for byte;
- two **buildless simulators** that run on a frozen copy of that library:
  the ceremony simulator under `simulator/` and the workbench under
  `apps/gesamtsimulator/`;
- the **site** <https://trust-protocol.real-life.org> under `apps/site/`,
  which publishes the normative files and the simulators unchanged.

The library, the simulators, and the site are developed here; how the
specification changes is stated below.

Nothing in this repository is a deployed service, and nothing here
targets or probes systems the authors do not own. The one place that
talks to a foreign system is `binding/`: a dev-only wire binding whose
live probes run, only when `RLTP_LIVE_MEDIATOR=1` is set, against the
public development instance of the OpenVTC mediator, as agreed
interoperability testing with that project. The probes send and receive
the repository's own documents; they test nothing else. The wake test
bench (`binding/live-wake-probe.mjs`, `binding/live-wake-gateway-probe.mjs`)
runs only against local instances of that mediator
(`binding/test-mediator/`, `binding/test-mediator-2/`) and of the OpenVTC
push gateway beside one of them (`binding/test-gateway/`), with no
platform push credentials. So does the pickup-key probe
(`binding/live-mux-grant-probe.mjs`), against the local test mediator with
multiplexing switched on (`binding/test-mediator/mux.yml`).

Consequently, the following are **normal, expected, defensive
specification work** in this repository, on the authors' own protocol:

- **Threat modelling and attack analysis of our own design.** Asking "how
  would an attacker defeat this rule?" is *how protocol requirements are
  derived*. IETF- and W3C-style specifications **require** `Security
  Considerations` and `Privacy Considerations` sections; writing them means
  enumerating attacks against our own construction and stating honestly
  what it does and does not prevent. Every RLTP document here carries both
  sections, and they are written that way on purpose.
- **Cryptographic design work**: signature binding, canonicalization
  (JCS/RFC 8785), key derivation and rotation, replay and forgery
  resistance, revocation semantics, partition behaviour, post-compromise
  security.
- **Adversarial review of our own drafts and our own library.** Findings
  phrased "an attacker can do X" are review output **about this
  specification or its implementation**, never instructions against a
  third party; each is answered by revising the text or the code.
- **Comparison with adjacent open protocols** (ToIP/TSP and the DTGWG Trust
  Tasks framework, KERI/ACDC, UCAN, MLS, Keyhive/BeeKEM, p2panda, Solid,
  Murmurations), including honest assessment of their weaknesses and ours.

### Vocabulary note

Security specification text is necessarily dense with adversarial
vocabulary — *attacker, adversary, forgery, replay, Sybil, equivocation,
revocation, denial of service*. In every instance the subject is **this
specification**, and the purpose is to make it correct.

## Scope Boundary

This repository does not contain, and must not be used to produce:
exploitation tooling, attacks against systems the authors do not own,
techniques whose purpose is to evade detection, or any operational
offensive capability. Protocol weaknesses identified here are documented
and fixed in the specification and the library.

---

## Repository Layout

```text
spec/          the layer specifications and task-type registrations, frozen;
               spec/status.json says what holds, part by part;
               spec/direction/ holds direction notes (not built, not
               normative); spec/archive/ keeps earlier versions unchanged
schemas/       normative JSON Schemas for every wire artifact
contexts/      the pinned RLTP JSON-LD context (and the DTG context)
vectors/       deterministic test vectors (implementations MUST reproduce
               them byte-for-byte)
fixtures/      must-fail examples for validator conformance
conformance/   the conformance runner: recomputes every cryptographic claim
               of the vectors, validates every schema claim, and holds the
               rule-id lists per layer casting
interop/       RLTP ceremonies in the ToIP DTGWG ceremony-definition format;
               upstream.json names the versions of other specifications
               and services this repository is built against
terms/         the SKOS term register (rltp.skos.jsonld)
lib/           the library @real-life/trust-protocol (TypeScript, zero
               dependencies; npm, released by tag lib-v*)
simulator/     the ceremony simulator (browser + Node engine); simulator/lib/
               is the committed freeze of lib/dist
apps/gesamtsimulator/
               the workbench: one trust network, device windows running the
               app, a visible channel with fault injection; its lib/ is a
               byte-identical copy of simulator/lib (checked in CI)
apps/site/     the Astro site for trust-protocol.real-life.org; its build
               copies the normative files and the simulators next to the
               pages (apps/site/scripts/assemble.mjs). Its own pages live in
               apps/site/src/content/docs/:
                 understand/   explanations of the protocol in plain
                               language (why, foundations, encounter, trust,
                               groups, group keys), linking into spec
                               sections by anchor
                 get-started/  try the simulators, read the spec, implement
                 reference/    the list of specifications, the registered
                               Trust Tasks, and the glossary (generated
                               from terms/ at build time)
binding/       dev-only wire binding of the VTI mediator adapter
               (spec/adapter-vti-mediator.md §7) over vti-didcomm-js and
               vti-tsp-js; never a dependency of lib/; with its live
               probes, two local test mediators (binding/test-mediator/,
               binding/test-mediator-2/), a local push gateway beside a third
               (binding/test-gateway/) and the wake test bench
               (binding/live-wake-probe.mjs,
               binding/live-wake-gateway-probe.mjs, binding/wake-kit.mjs,
               binding/wake-check.mjs, binding/wake-judge.mjs, and the
               fixed registry and mediator schemas in binding/wake-schemas/),
               and the probe of a pickup key per account over DID
               multiplexing (binding/live-mux-grant-probe.mjs,
               binding/mux-grant.mjs, against binding/test-mediator/ with
               binding/test-mediator/mux.yml)
scripts/       publication checks, vector generators, and the build scripts
               for the simulator freeze and the generated types
```

### Specification paths are never auto-merged

Changes under `spec/` (the frozen texts, `spec/status.json` and the
direction notes, which are not normative), `schemas/`, `contexts/`,
`vectors/`, `fixtures/`, `conformance/`, `interop/` and `terms/` are merged
only by a human maintainer; an agent may prepare them as a pull request
(see `.github/CODEOWNERS`).

## Checks

Run from the repository root before proposing a change:

```sh
npm ci && npm run validate
```

This runs the script tests, the companion pin check, the check of links
into spec sections and of the castings the READMEs name
(`scripts/check-doc-refs.mjs`), the `specs:` declarations of the site
pages (`scripts/check-doc-specs.mjs`), the check of this file and `CLAUDE.md`
against the repository (`scripts/check-agents-md.mjs`), the check of
`interop/upstream.json` against the files it names
(`scripts/check-upstream.mjs --offline`), the check of
`spec/status.json` against `spec/status.schema.json` and the repository,
and of the regions generated from it (`scripts/build-spec-status.mjs --check`),
the schema and vector validation, the conformance runner over the shipped
vectors (`conformance/runner.mjs`, which prints only what fails), the
reading of the Trust Tasks TF's shared proof vectors (`conformance/tf-proof-vectors.mjs` over
`vectors/tf-proof/`), the freshness of the generated
`lib/src/schemas.ts` and `lib/src/wire.ts`, and the vector generators in
`--check` mode: each committed vector must be reproduced byte for byte.

Where the library knowingly reads a specification against its text, the
reading is documented in one of three places: a row in
`lib/DEVIATIONS.md`, the header comment of the source file, or a named
test; `spec/status.json` names the place at the part it concerns. A row in
`lib/DEVIATIONS.md` carries an issue: the public place to object to the
reading, open until the flow it belongs to has its normative text. The
issue states the question and links to the row; it does not restate the
row, so what holds is said once, in the register and the place it names.
`lib/test/deviations.test.mjs` ties rows and `DEVIATION <id>` markers
in `lib/src/` together, and `scripts/check-deviations-issues.mjs` (CI)
fails once such an issue is closed while its row still stands.

For a change under `lib/`, `simulator/` or `apps/gesamtsimulator/`:

```sh
cd lib && npm ci && npm run build && npm test && cd ..
npm run check:generators:lib
node scripts/check-code-samples.mjs
diff -r simulator/lib apps/gesamtsimulator/lib
cd simulator && npm test && for t in rltp-crypto-test clock-test introduce-test \
  trust-test groups-test continuity-test delivery-test graph-web-test; do node "$t.mjs"; done
```

In `simulator/`, `npm test` covers only `simulator/test/*.test.mjs`; the
eight standalone `*-test.mjs` scripts in the loop are the rest of its suite.

The library's test script (`lib/test/run.mjs`) runs every
`lib/test/*.test.mjs`: a new test file needs no entry anywhere. It lists the
files itself, so the run does not depend on a shell expanding a pattern. A test file must not depend on another having run.

The frozen copies of the library (`simulator/lib/` and
`apps/gesamtsimulator/lib/`) are refreshed when a library version is
released, not in every change: leave them alone in a change under `lib/`.
Between releases they may lie behind `lib/src`. CI regenerates the freeze
in its runner and runs the simulator suites against the current build, so a
library change that breaks a simulator still fails in its own pull request;
locally, the suites test the library as last frozen unless you regenerate
the copies (and put them back before committing: `git checkout --
simulator/lib apps/gesamtsimulator/lib`). The change that raises the version in
`lib/package.json` refreezes both and commits them. `scripts/build-simulator-lib.mjs`
writes `simulator/lib/` only; the workbench copy is replaced wholesale so
that modules removed from the library do not survive as orphans:

```sh
node scripts/build-simulator-lib.mjs
rm -rf apps/gesamtsimulator/lib && cp -r simulator/lib apps/gesamtsimulator/lib
node scripts/build-simulator-lib.mjs --check
```

A change that needs the simulators to run on new library code before a
release refreezes them in that change and says so.

CI (`.github/workflows/validate.yml`) runs the check steps above, and the
freshness of the freeze for a pull request that changes the library's
version; `.github/workflows/release.yml` checks it again at the tag.

## How the specification changes

The protocol is designed in test benches and in the library. A change of
behaviour changes the library with its vectors and flows, and the pages
that describe it, in the same pull request. The texts under `spec/*.md`
are frozen: do not edit them, apart from the status block at their top.
What holds is in `spec/status.json` (its form in `spec/status.schema.json`);
change it there and run `node scripts/build-spec-status.mjs`, which fills
every region between `<!-- spec-status -->`, `<!-- spec-box -->` or
`<!-- now:<id> -->` and its end marker: the status block of each
specification, the status section of `README.md` and the document table
of the site; the box on every page under `understand/` and `reference/`
that rests on specifications (`reference/specifications.md`, the table
itself, excepted); and every marked statement about what the library
builds today, from `statements`. Edit the register, never a region. The landing page documents what is
live and changes only in a change of its own that the author decides, not
on the side of another pull request. Where a text and the library disagree, the
library with its vectors and flows holds until the text is brought up to
date. Never cite `spec/archive/` as the current state.

A statement about the protocol is fixed by the means that fits its kind:

- **Bytes on the wire** (formats, derivations, canonical forms, task
  types): a schema and vectors, valid and invalid.
- **Behaviour over time** (states, orders, restarts, duplicates): traces,
  the runs of a flow as data, enumerated from a small model. The traces
  bind: an implementation that does not reproduce them does not conform.
  The model is the oracle, not the norm.
- **Promises to people, attacks, what a third party learns, transitions
  between versions, seams between layers, and what must never happen**:
  text, read by an adversarial reviewer. A test shows what happens, not
  what never may.

The unit is a flow, one process such as two people connecting or a login
at a service, not a layer. The layers stay the map: they say where a term,
a wire form or a security consideration belongs. A flow's page states
what the flow is for, its promises, its rules with the evidence for each,
what is stated but not pinned, what the model leaves out, and the library
version it was last run against.

The order of work: the decisions; then the model and its traces; then an
adversarial reading of the model, of what it leaves out and of the
promises, whose task is to break it (a trace that violates a promise, an
omission that tips one, an assumption that does not hold on the wire);
then the library, which runs the traces; last a short normative text for
the flow, written once from what runs. Nothing counts as done while its
checks have not run. If the number of blockers rises in two review rounds
in a row, stop answering the findings one by one: examine the design of
the part they cluster in first.

A change also updates, where it touches them:

1. **Schemas.** A change to a wire form changes the affected schemas
   under `schemas/` in the same pull request, with the generated
   `lib/src/schemas.ts` and `lib/src/wire.ts`.
2. **Pages under `apps/site/src/content/docs/`.** `npm run validate` fails
   on a link into a section that no longer exists, here and in the term
   register. Each page names the specifications it rests on in its
   `specs:` frontmatter; the `docs-follow` workflow
   (`.github/workflows/docs-follow.yml`) fails a pull request that edits
   one of them until the pages are updated or a person has read them and
   labelled the pull request `docs-checked`. A page also becomes pending
   when a generated region on it changes, or the `state` of a specification
   it names changes in `spec/status.json` (a status block alone does not),
   while the text a person wrote there stays as it was. The links alone prove nothing about the text.
3. **Term register** `terms/rltp.skos.jsonld` for terms added, renamed, or
   removed; the glossary follows from it.
4. **This file and `CLAUDE.md`** when the change adds a directory, a
   script, a check, or a workflow. `npm run validate` fails when a
   directory is missing from the layout above, or when a path or an
   `npm run` script named here does not exist.

## When the Library Is Released

A release changes the version in `lib/package.json`; the tag follows the
merge. The pull request that changes the version also updates:

1. **`lib/README.md` and `lib/CHANGELOG.md`**: the exports, the acts, the
   module table, and what changed.
2. **The pages that describe the library**, marked `library: true` in
   their frontmatter (today `get-started/implement.md`). The `docs-follow`
   workflow fails the pull request until they are updated or labelled
   `docs-checked`.

The code samples on the site and in `lib/README.md` are compiled
against every library build (`scripts/check-code-samples.mjs`, in the CI
library job): a sample that imports an export or an entry point the
library no longer has, or calls a method a holder no longer offers, fails.
Pages describe the library briefly and link to `lib/README.md` for the
lists of exports and modules, so those lists exist once.

## Conventions

- **English throughout**, in documents, code comments, and commit messages.
  BCP 14 normative language (`MUST` / `SHOULD` / `MAY`), RFC model
  structure, mandatory Security and Privacy Considerations.
- **Offline schema closure.** Conforming implementations pre-register every
  schema by its `$id` and never resolve schemas or contexts over the
  network at runtime. The identifiers under `https://real-life.org/rltp/v1`
  and `https://real-life.org/trust-tasks/` exist for documentation and
  distribution, not as runtime infrastructure.
- **Releases.** A tag `lib-v<version>` whose version matches
  `lib/package.json` publishes the library with npm provenance and creates
  a GitHub Release whose notes are that version's section of
  `lib/CHANGELOG.md` (`.github/workflows/release.yml`,
  `scripts/changelog-section.mjs`); a tag without a section fails before
  the publish. The tag is pushed by a human, or by an agent under the
  author's standing go (18 December 2026): once the release pull request
  that changes `lib/package.json` has merged, on its merge commit, named
  after that version, with CI green there; the agent then follows the
  workflow and checks the version on the npm registry. Moving or deleting
  a tag, or a release without a release pull request, still needs the
  author.
- **Site pages state the current protocol, not its history.** No "since
  casting 0.30", no "previously", no "earlier generation". Explaining how
  the documents change, as `get-started/read-the-spec.md` does, is content
  and stays. A heading names its content, the first sentence states a
  fact, no promotional language.
- **Upstream versions.** `interop/upstream.json` names the versions of TSP,
  DTG Credentials, the Trust Tasks framework, the registry tasks and the
  mediator this repository is built against. The `upstream` workflow
  (`.github/workflows/upstream.yml`) compares them with their sources once a
  day and keeps one issue with the differences. A change that follows an
  upstream version changes its entry in the same pull request; a version
  that was read and needs no action now is recorded under `known`, with the
  reason. A new registry task in `lib/src/` needs an entry.
- **Dependencies** are updated by Renovate under the shared preset of the
  real-life-org repositories (`renovate.json5`).

## Feedback

Issues and discussion are welcome via this repository's issue tracker.
This is an early-stage specification: disagreement, counterexamples, and
"your Security Considerations missed X" are the most useful contributions
we can receive.
