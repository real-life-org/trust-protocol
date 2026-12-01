# Deviations from the specification

Where this library knowingly reads a specification differently from its
text, the reading is documented in one of three places: a row here, the
header comment of the source file, or a named test. Each row here carries
the issue that asks for the text to settle it. `test/deviations.test.mjs` checks that every `DEVIATION <id>`
marker in `src/` has a row here and that every row with code names a file
that carries its marker; `scripts/check-deviations-issues.mjs` (CI) fails
once an issue is closed while its row still stands, so a settled
specification cannot leave a deviation behind unnoticed.

A row is `pending` until the code that carries it lands; then `code` names
the files.

| id | issue | code | since | reading until settled |
|---|---|---|---|---|
| D1 | https://github.com/real-life-org/trust-protocol/issues/154 | `src/access/exchange.ts`, `src/membership/replica.ts` | 0.13.0 | The stage-1 group log types `x-access-entry/0.1`, `x-access-sync/0.1`, `x-access-page/0.1` are replication ingress (Replication 7.1, 7.3, I14), not signals under Access 3370, although they travel as trust tasks. |
| D2 | https://github.com/real-life-org/trust-protocol/issues/155 | `src/access/log.ts` | 0.13.0 | A `member.leave` defeats every `member.add` of its subject that is not causally after it (leave ∥ add of one subject, absent from the matrix of Access 3.6); no re-admission after a leave, read from rule 0 with pending exits as members (3315, 5400). |
| D3 | https://github.com/real-life-org/trust-protocol/issues/156 | `src/access/genesis.ts`, `src/keys-seed.ts`, `src/ports.ts` | 0.13.0 | The founder's `serviceIdentity` in the genesis is derived per person and group from the root IKM with the group DID as input, under the prefix `rltp/v1/x-service-identity-stage1/`, because Identity §7's derivation needs the genesis digest the genesis itself fixes (Access 3265). |
| D4 | https://github.com/real-life-org/trust-protocol/issues/157 | `src/access/log.ts` | 0.13.0 | A back-dated `member.add` authored by a member who has left has no disposition; the library names the risk and applies the operation where it is valid at its position (Access 3325). |
| D5 | https://github.com/real-life-org/trust-protocol/issues/181 | `src/keys-seed.ts`, `src/ports.ts`, `src/shared-connect-holder.ts` | 0.15.0 | The messaging identity of a shared-connect encounter (the per-encounter peer DID the documents travel between) is derived from the root IKM and the 16-byte challenge this side minted, under the prefix `rltp/v1/x-shared-connect-stage1/`, outside the label registry of Identity §6.1; the pairwise identifier itself is a register label (the holder module), and the flow machines' `sharedConnectSeeds` still derive it under the same prefix for the wire binding. Settled by the Encounter casting that adopts shared-connect and names the messaging identity. |
| D7 | https://github.com/real-life-org/trust-protocol/issues/219 | `src/adapters/vti-mediator.ts`, `src/keys-seed.ts`, `src/ports.ts` | 0.24.0 | The transport adapter of the VTI mediator profile opens from a carrier context the key provider gives (`KeyProvider.carrierContext(N, C)`: the principal with its `sign` and the connection DID, from one call), and the delivery hint names that context's connection DID; the profile has the adapter's factory derive the pair itself from (root, `C`, `N`) and refuse supplied identities (§1, §8, RLTP-VTI-1215). The common origin of the two is the provider's duty: by construction in `seedKeys`, a conformance duty for a provider a host writes. The root-based `create` and `deliveryHint` remain, deprecated, with the profile's reading. Settled by a casting of the profile that states the carrier context. |
| D8 | https://github.com/real-life-org/trust-protocol/issues/235 | `src/keys-seed.ts`, `src/login/keys.ts`, `src/ports.ts` | 0.27.0 | EXPERIMENTAL. The keys of the person's login identifier toward a service (`loginLogKey`: one DID log of the person per service DID, `did:vh` as a trial) derive from a secret `HKDF-SHA-256(root IKM, salt empty, info rltp/v1/x-login-log/, 32)`, and each key from that secret under the JCS of `{index, method, profile x-anmeldung-log/1, purpose login identifier, role, scid, subject_method}`, with `method` and `scid` from the service's verified log (`VerifiedService`), outside the label registry of Identity §6.1 and against Identity §4. Replaced at identity stage 3 (a generated secret instead of a derived one); identifiers made with it are a trial, no migration of accounts is promised. |
