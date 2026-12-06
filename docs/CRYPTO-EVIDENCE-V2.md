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

Only Ed25519 is currently implemented. A two-Ed25519-signature test
demonstrates all-required policy, not PQ hybrid cryptography. No silent
fallback or automatic algorithm discovery. SHA-384 here is a separate
experimental evidence digest; existing SHA-256 archive chains, replay
identities and persistent data are not changed.

## Remaining work

Independent protocol review, standard-format interoperability assessment
(e.g. COSE/JOSE before any public format decision), optional native or
vetted ML-DSA with reference/cross-provider vectors, external host signer
interfaces, independently protected freshness and key lifecycle policy,
historical verification/renewal, and separate release qualification.
A valid signature does not establish immutable storage, proof of
historical time, permission to replay or a production cutover. No API
export or existing archive verification call is switched to this prototype.
