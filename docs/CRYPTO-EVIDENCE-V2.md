# Experimental cryptographic evidence envelope v2

Status: repository-only prototype for #453. Not a public API, standardized
wire protocol, archive migration or production security claim. Existing v1
witnesses and identifiers remain byte-compatible.

## Trust inputs

The caller supplies the original bounded archive bytes, an independently
authenticated exact checkpoint byte sequence, and an independently trusted
policy. The policy pins the purpose (audit-archive or mcp-occurrence-archive),
scope and exact required signer set. Each signer is pinned by algorithm,
key ID and externally trusted public key. An envelope never chooses its
own trust policy. The prototype restricts scope and IDs to bounded ASCII
identifiers. The host must still validate the checkpoint's domain semantics,
freshness, archive completeness and authorization separately.

## Transcript and verification

The canonical UTF-8 JSON transcript uses a fixed field order: schema,
purpose, scopeId, checkpoint, payload, requiredSigners. Checkpoint and
payload each carry a fixed SHA-384 digest and original byte length.
Required signers are sorted by key ID and contain algorithm, key ID and
SHA-384 fingerprint of the DER SPKI public key. All signers sign the same
transcript, excluding only the signatures array. The detached envelope
appends signatures in the same order, using canonical base64. Verification
rebuilds the whole expected envelope from independently trusted inputs,
compares exact encoded bytes, and then verifies every signature. Unknown
algorithms, duplicate key IDs or fingerprints, missing/extra signatures,
unsigned fields, duplicate JSON keys, other encodings and scope or
checkpoint substitutions fail closed. Bounds: payload 64 MiB, checkpoint
64 KiB, envelope 32 KiB, at most four signers.

The repository-only prototype now supports Ed25519 and optional native
ML-DSA-65 (FIPS 204, pure signing with empty context). ML-DSA-65 signatures
are 3309 bytes; the exact size and native key type are enforced. The
existing v1 registry remains Ed25519-only. Native key import and actual
sign/verify operations must succeed; an unsupported provider cannot
satisfy a required PQ signer. No downgrade or automatic negotiation.
Node 22 remains supported for legacy verification; a separate mandatory
Node 24 CI lane requires a successful native capability probe and actual
Ed25519 + ML-DSA-65 all-required-signatures tests. Same-provider tests
are not independent conformance vectors or certification.
SHA-384 here is a separate experimental evidence digest; existing SHA-256
archive chains, replay identities and persistent data are not changed.

## Standards assessment (provisional)

RFC 9964 (May 2026) defines ML-DSA for JOSE and COSE, including AKP key
encoding; RFC 9864 specifies fully identified signature algorithms.
For a public JSON format prefer evaluating detached/general JWS
(RFC 7515) with protected per-signature algorithm/key headers, a signed
purpose/scope/checkpoint/signer-set payload and externally enforced
all-required policy. JWS multi-signature serialization alone does not
enforce that policy. COSE_Sign (RFC 9052) is a compact CBOR alternative
when bandwidth and binary integration matter. RFC 10073 defines composite
ML-DSA algorithms for X.509, not this prototype's independent signatures.
Do not claim interchangeability or silently relabel prototype bytes as
standard signatures. Freeze the public profile only after interoperability
and independent review; this experiment remains private.

References:
- https://www.rfc-editor.org/rfc/rfc9964.html
- https://www.rfc-editor.org/rfc/rfc9864.html
- https://www.rfc-editor.org/rfc/rfc7515.html
- https://www.rfc-editor.org/rfc/rfc9052.html
- https://www.rfc-editor.org/rfc/rfc10073.html
- https://nodejs.org/api/crypto.html
- https://csrc.nist.gov/pubs/fips/204/final

## Independent known-answer verification

The Node 24 native CI lane additionally verifies a bounded public subset of
NIST ACVP sample data from [source commit c719d09](https://github.com/usnistgov/ACVP-Server/tree/c719d09ba78c58c8a2083f0967c23fafb2e088bc/gen-val/json-files).
`test/fixtures/ml-dsa65-acvp-empty-context.json` contains only public key,
message, signature and provenance, never the source private keys. Both
cases are external-interface pure ML-DSA-65 with empty context, matching
this prototype's supported profile.

- sigGen FIPS204 group 3 case 45: the public key from internalProjection,
  original message from prompt and signature from expectedResults are
  cross-checked at extraction. The independently generated signature
  must verify.
- sigVer FIPS204 group 3 case 40: the original prompt signature and key
  must fail verification, as specified by expectedResults.

The public key octets are wrapped in the RFC 9881 SPKI encoding for
ML-DSA-65 in the test only. The suite does not implement the primitive.
Tests also mutate the positive vector's message and signature.
These are independent known-answer verification inputs, not a complete
ACVP validation campaign, independent verification of EI-generated
signatures by a second provider, or FIPS certification.

## Key lifecycle and independent historical evidence (proposed)

This is the lifecycle design for acceptance 5 of #453. The current v2
prototype verifies exact bytes against a caller-supplied policy; it does not
resolve historical policy, establish time, enforce revocation or authorize
renewal. A valid mathematical signature is not an acceptance decision.

### Policy and trust ownership

The host or an independent evidence authority owns an authenticated,
append-only policy history. Each policy revision must bind purpose, scope,
format, exact signer IDs, algorithms and key fingerprints, a predecessor
policy digest and a monotonically increasing revision. Pin its root and
latest committed revision independently of the archive and signing keys.
No sender-selected policy, untrusted key URL, downgrade, reuse of a key
identity with different material, or rollback to a stale policy. The
existing experimental envelope binds the signer set but not a policy
revision; a future versioned format must bind the policy revision/digest
before supporting lifecycle-aware verification.

Maintain separate key states (active, retired, revoked, compromised,
unknown). A key can be retired for new signing without erasing its
historical verification material. Revocation/compromise time and reason
must be authenticated independently, not inferred from a timestamp carried
in the signed evidence. Unknown status or unverified policy history
requires refusal, not an assumed active key. Host-held signing keys and
authority/anchor keys are separate trust domains; EI must not require
exporting production private keys.

### Decision matrix

| Requested operation | Required independent inputs | Disposition |
| --- | --- | --- |
| New evidence | Latest authenticated policy, exact active signer set, current authorized checkpoint | Require all signatures; reject old policy, retired/revoked/unknown keys and unavailable required suite |
| Rotation | Independently authorized successor revision with exact predecessor digest and new key fingerprints | New evidence uses successor; preserve old evidence and historical public keys; no implicit fallback |
| Historical verification | Original exact bytes, pinned historical policy and independently authenticated observation of envelope digest and checkpoint before relevant retirement/revocation/compromise cutoff | Return historical verification only; never authorize new signing, replay or current state |
| Revoked or compromised key, uncertain effective time or missing trustworthy observation | Independent policy and incident disposition | Refuse historical authenticity claim; retain bytes for forensic review; do not renew as if trusted |
| Evidence renewal | Verified original, authenticated policy/observation chain, authorized active successor signers and externally pinned new anchor | Append separate renewal record; bind original envelope digest, old anchor, policy revision, checkpoint and renewal predecessor; never replace original |
| Replayed or rolled-back anchor, wrong scope, missing hybrid component, conflicting key or policy | Independently pinned monotonic head and exact policy | Refuse; do not reset the trust head or retry weaker algorithms |

For compromise, a trusted pre-cutoff observation is necessary but may
not be sufficient: an investigation may place the actual compromise
earlier than discovery or invalidate the historical policy. A host must
not treat an operator-entered date or successful signature check as
evidence of when a signature first existed.

### Anchor and renewal boundary

An observation must independently bind the exact immutable envelope bytes
(for example a SHA-384 digest), original checkpoint and policy revision,
purpose and scope, and an authenticated time or ordered sequence. The
verifier needs an independently protected latest checkpoint to detect
rollback. A signature made with the same potentially compromised key
cannot independently establish this observation. Evaluate a trusted
timestamp authority (RFC 3161) or externally anchored transparency/WORM
evidence with separately trusted checkpoint verification; mere local file
mtime, archive timestamp, mutable database row or a storage label is
insufficient. Time and order have distinct semantics: an ordered log alone
does not prove UTC time unless the relevant cutoff is anchored to that order.

For renewal, validate original bytes and historical policy first; create
new evidence referencing the original and the verified observation, using
the current required signer set and independently protected successor
anchor. Do not silently convert old archive hashes, update legacy Pattern
markers or derive new logical IDs. Renewal adds integrity evidence; it
does not recover lost data, reverse an effect or establish authenticity
retroactively after compromise.

### Prototype regressions and remaining validation

The current exact-policy primitive is exercised with separate old and
rotated key sets, including replay under the wrong policy, key-ID reuse
with different material, revoked-signer stripping and checkpoint replay.
The old bytes remain mathematically verifiable when explicitly given the
old policy. This is intentionally NOT proof that the old key is still
trusted. A future host-facing lifecycle resolver must authenticate policy
and observation history, distinguish historical-only from current
acceptance, and test tampered time, stale checkpoints, compromise
cutoffs, renewal chain forks and rollback before any public release.
Independent lifecycle/protocol review and deployed anchor evidence remain
open. No acceptance or certification is completed by this design alone.


## Private renewal-chain verification experiment

`scripts/evidence/crypto-renewal-chain.mjs` verifies one original envelope
and one to eight append-only renewal envelopes. It does not emit a new
archive or activate a watch. The independently trusted host supplies the
current authority public key, policy-history head digest/revision and
ordered high-water sequence, plus an exact ordered list of anchor digests
and the terminal envelope digest. Each anchor authenticates one observation
against that SAME current history frontier; refreshed authority attestations
are required for earlier observations when the frontier advances. An old
valid authority signature alone cannot establish freshness.

Each renewal envelope uses the existing experimental evidence transcript
with the original checkpoint bytes and a canonical JSON link as its payload.
The link field order is schema (`ei.experimental.evidence-renewal.v1`),
purpose, scopeId, ordinal (one-based), originalPayloadDigest,
originalCheckpointDigest, originalEnvelopeDigest, originalObservationDigest,
predecessorEnvelopeDigest and predecessorObservationDigest. All digests are
lowercase SHA-384 of exact bytes. Verification derives this link rather than
trusting a sender's claimed predecessor. It requires strictly increasing
observation sequences, nondecreasing policy revisions, and all signatures
required by each historical policy. Missing, reordered or substituted links,
wrong scope, stale/mixed authority frontier, and known compromise fail closed.
The experiment intentionally refuses known compromised historical keys even
if later renewal signatures are valid. It cannot renew evidence after its
original authenticity has become unverifiable, and it does not implement
algorithm-obsolescence migration, independently operated time authorities,
a durable external anti-rollback store, or a public renewal/signing API.
Host-authenticated pins are a precondition, not evidence produced by EI.
The historical-only result never authorizes signing, replay or activation.


## JOSE profile evaluation (test only)

The Node 24 native CI lane evaluates General JWS with the exact existing
lockfile-pinned dev-only transitive dependency jose 6.2.12. This is a new,
separate test serialization of purpose/scope, policy revision/digest, exact
checkpoint/archive digest and full required signer set. It does NOT relabel
or accept the private v2 envelope as JWS. RFC 7515 signing input is
base64url(protected header) + "." + base64url(payload); use fully identified
Ed25519 (RFC 9864) and ML-DSA-65 (RFC 9964) algorithm names.
The test independently creates JWS signatures with Node crypto and
verifies via JOSE flattened verification, then reverses direction.
Both may use the same primitive provider; CIRCL interoperability remains
a distinct check. Every protected header is rebuilt from the trusted
algorithm, key ID and profile type. Unprotected headers, alternative
encodings, extra/missing/duplicate signatures, incorrect scope/revision,
untrusted key URLs and altered payloads fail the all-required profile.
The library's generalVerify intentionally succeeds on the first valid
signature; the test demonstrates why EI must require all components
instead of adopting that result as a hybrid policy. No runtime JOSE
dependency or public protocol decision is made by this experiment.
COSE and AKP key-exchange profiles, authority integration and independent
protocol review remain separate work.

## Policy-revision-bound private review candidate

The earlier `ei.crypto-evidence.v2` transcript is preserved byte for byte
for existing repository fixtures and the historical/renewal experiments.
A separately selected, private `ei.crypto-evidence.policy-bound.v1` profile
adds two signed fields immediately after scopeId: policyRevision (positive
safe integer) and policyDigest (fixed SHA-384, lowercase 96 hex characters).
The independently trusted policy supplies revision and revisionDigest.
All other canonical fields, signer ordering, bounds, signature encodings
and all-required verification are unchanged. The verifier entry point
selects the schema before parsing received bytes: there is no fallback,
sender negotiation or automatic conversion. The new profile requires
externally authenticated exact policy revision bytes/digest and signer set;
it binds that identity but does not authenticate the policy, check its
freshness, authorize signing or validate archive completeness.

The native CI lane compares exact independently assembled transcripts
and signatures in both directions, including identical signer sets with
changed policy revisions, unknown fields, duplicate names, cross-profile
substitution and hybrid signature stripping. Independent transcript
construction here is a separate implementation in test code using the
same native primitive provider, NOT a human protocol review. The original private historical and renewal entry points continue to
consume their original schema only. Explicit policy-bound historical,
authority-anchored and renewal entry points derive the signed revision
and digest from the authenticated history row, not from an envelope
or caller override. All records of a policy-bound renewal chain must
use that profile; mixed-profile migration is not supported. Tests
cover same-key revision relabelling even under a freshly signed authority
observation, full renewal, stale revision, compromise, mixed-profile
substitution and hybrid stripping. No public profile is selected;
choosing standard serialization and qualifying host-controlled trust
inputs remain explicit separate decisions.

## Remaining work

Independent protocol review, standard-format interoperability assessment
(actual COSE/JOSE interoperability before any public format decision),
independent ML-DSA reference/cross-provider vectors, external host signer
interfaces, independently protected freshness and key lifecycle policy,
historical verification/renewal, and separate release qualification.
A valid signature does not establish immutable storage, proof of
historical time, permission to replay or a production cutover. No API
export or existing archive verification call is switched to this prototype.
