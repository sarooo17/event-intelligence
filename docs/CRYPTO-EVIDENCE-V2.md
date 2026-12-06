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

## Remaining work

Independent protocol review, standard-format interoperability assessment
(actual COSE/JOSE interoperability before any public format decision),
independent ML-DSA reference/cross-provider vectors, external host signer
interfaces, independently protected freshness and key lifecycle policy,
historical verification/renewal, and separate release qualification.
A valid signature does not establish immutable storage, proof of
historical time, permission to replay or a production cutover. No API
export or existing archive verification call is switched to this prototype.
