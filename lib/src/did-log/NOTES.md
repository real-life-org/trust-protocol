# did-log: notes

A did:webvh 1.0 log written and verified without witnesses, watchers or a
web location (`log.ts`). The DID string is a template with `{SCID}` and
`parameters.method` is a setting (`profiles.ts`): the same code writes and
verifies `did:webvh:{SCID}:<host>`, `did:vh:{SCID}` and
`did:scid:vh:1:{SCID}`. Where the two texts differ, the profile names whose
rules apply (`family`: did:vh or did:webvh). JCS, base58btc and
`eddsa-jcs-2022` come from the library's `core` and `crypto`; nothing else.

Spec text: did:webvh `spec-v1.0/specification.md` and
`schemas/v1.0/log_entry.json`, did:vh `spec/specification.md` (the editor's
draft at DIF), didwebvh#305.

## The log

`create` writes the first entry (Create, steps 1 to 6): one or more update
keys, the hashes of the next ones (pre-rotation), a document with one
Ed25519 key for `authentication`. `rotate` lets the committed key sign,
commit to a new one, and changes the document's key or keeps it. A key
change replaces only the public key of the one verification method and
keeps every other member of the document (`service`, `alsoKnownAs`, ...).
A document with other than exactly one verification method, listed as the
only entry of `authentication`, is refused with an error: it is unclear
which key the change replaces. One rule, checked on the result: `loginKeys`
lists the keys a login can use in a document, each with the `kid` fragment
it is found under (method id exactly `<did>#<fragment>`, non-empty
fragment, no path or query, no relative id; `Multikey` controlled by the
DID; Ed25519). A login verifier reads keys only through it. `create` and
`rotate` call it on the new document before signing and throw unless it
yields exactly the new key (or, without a key change, the same keys as
before, at least one), so no entry is written whose result the login cannot
use. `deactivate` does not ask for a login key: a deactivated identifier
logs no one in.
`deactivate` turns pre-rotation off and writes `deactivated: true` with
`updateKeys: []` one second later (two entries, as Deactivate says for a DID
under pre-rotation). `append` writes any entry, signed by any key, and
`createUnchecked` a first entry with any parameters, for the tests of
rules; neither is in the entry point.

What `create`, `rotate` and `deactivate` return, `verify` takes under the
same profile, as the log of the same DID; otherwise they throw with
verify's reason and return nothing, also for `unsupported`, and for
`deactivate` under pre-rotation never only the first of its two entries.
`rotate` and `deactivate` verify the log they continue before they write.
The clock of that check is the time of the last written entry: the writer
does not know the verifier's clock, so "not in the future" is the
verifier's rule; every other rule is checked by the writer. One consequence:
a `versionTime` with more than three fractional digits (did:webvh allows
any) writes no log, because the proof's `created` is the same string and
`diVerify` takes at most three. Every public key given to a writer must be
32 bytes. `fromJsonl` reads JSON Lines
strictly: at most one final newline, every other line, a blank one
included, must hold a JSON value, else the input is invalid. did:webvh 1.0
(The DID Log File) says each entry has "all extra whitespace removed, a \n
character appended, and the result added to the DID Log file"; it says
nothing about empty lines, so this is the stricter reading, not a rule of
the spec.

Every entry is signed through a `Signer`: the Ed25519 public key and a
function that signs the hash data (`diSignWith`). The private key stays
with the caller; Ed25519 is deterministic, so the entry is byte for byte
the one `diSign` writes with the same key. The public key is copied when a
call begins.

`verify` copies its input (as JSON) and checks the copy, entry by entry:
parameters, the keys that may sign (pre-rotation or not), the proof,
`versionId`, the SCID of the first entry, the entry hash, `versionTime`,
`state.id`. The log is valid only if every entry is (Applying Peer-to-Peer
Updates resolves with the `versionId` of the last entry). The result is
`ok`, `invalid`, or `unsupported` (did:vh `featureNotSupported`): a
well-formed log with a version or a feature this code does not build. No
input makes it throw.

## Where this reads the text one way, or departs from it

- `versionTime`: whole seconds under did:vh (its rule), fractional seconds
  allowed under did:webvh. `proof.created` is checked by the library's
  `diVerify`: it must be present, a UTC time (`Z` or `+00:00`) with at most
  three fractional digits and a valid calendar date, and it is signed; it
  is not compared with `versionTime` or the clock. The did:webvh schema
  lists `created` as optional.
- `create`, `rotate` and `deactivate` take `versionTime` as a parameter.
  The caller passes the current time; both methods ask for it (did:webvh
  "the current time in UTC ISO8601 format", did:vh "the current time in UTC
  ISO8601 format in whole seconds"). Fixed times are for tests only. The
  module reads no clock.
- `proof` must be a list of exactly one proof, and an entry carries only
  the five properties. This is a rule of this module, not a duty did:webvh
  states without doubt: the prose lists five properties and shows a list,
  the schema allows a bare proof object, more than one proof, and does not
  forbid other properties.
- `null` in `parameters` is rejected. Both methods forbid producers to use
  it; did:webvh's note asks resolvers to accept it from early
  implementations as the default value.
- Not built, and `unsupported`: a `method` of another well-formed version
  (did:vh: `featureNotSupported`; did:webvh only says resolution
  terminates, so the same classification is ours there), a non-empty
  `witness`, a non-empty `watchers`, `portable: true` in the first did:webvh
  entry. A non-empty `witness` that is malformed is `invalid`: no
  `threshold` or one that is not an integer from 1 to the number of
  distinct witness ids, an empty or missing `witnesses`, an `id` that is
  not an Ed25519 did:key, or duplicate ids (did:vh, The witness Parameter;
  did:webvh 1.0 states the same). An entry with an unknown `method` is not
  processed further; for the other features the rest of the entry must
  verify first, else it is `invalid`. A lower `method` is invalid.
- `updateKeys: []` without pre-rotation ends the log under did:vh (its
  Authorized Keys: "every later entry fails verification, including one
  that sets a non-empty nextKeyHashes or new updateKeys"); under did:webvh
  1.0 there is no such rule and such a log continues.
- did:webvh `state.id`: parsed by the ABNF with the rules beside it (dotted
  name, labels by RFC 1123, port 1 to 65535, no IP address, path segments).
  A percent-encoded ASCII character that no host name has (`%20`, `%2F`,
  `%00`) is `invalid`. Not done: IDNA processing (a name that decodes to
  non-ASCII, with only host-name characters in ASCII, is unsupported) and
  the TLS server identity check of RFC 9525.
- `state.id` must be the DID in every entry (no portability); did:webvh
  with portability only needs one entry to match the resolved DID, and the
  SCID to match in every entry.
- The `method` of did:scid:vh:1 is `did:vh:1.0`. This is an assumption of
  this module and says nothing about what interoperates today: the did:vh
  draft says "this specification does not define that case".
