# Cryptographic agility: scoped design and inventory

Status: design, semantic inventory and private compatibility slices; not a new release, a
post-quantum security claim, or certification. Tracked in #453.
Baseline: `784ce08610203b8e34cfd192bcadb43e289b29d0`. Code search and manual inspection of the principal
boundaries; a complete machine-checked inventory is a follow-up acceptance.

## Repeatable source inventory

Run from a repository checkout:

```sh
node scripts/evidence/crypto-inventory.mjs --out crypto-inventory.json
```

The CI test job also publishes this report as `crypto-inventory`. It reads
the exact checked-out Git commit/tree and tracked blob bytes, not a dirty
working tree. It lists every scanned executable/configuration path (including
zero-hit files), blob identity, classification and candidate category/line
numbers, without copying source strings or environment values. Tests,
reference providers, independent oracles, examples, workflows and package
manifests are included; lockfiles are pinned, not interpreted as actual usage.

This is a reproducible **lexical discovery** aid, not a complete semantic
review: comments and unrelated words may match, aliases or indirectly used
dependencies may escape detection. Review candidate call sites against the
following purpose map; separately inventory transitive crypto, deployment
TLS/OAuth, host key custody and evidence retention. Do not equate discovery
counts or a green test with a completed crypto-agility inventory.

## Inventory and transition order

| Boundary | Current primitive / protocol | Initial decision |
| --- | --- | --- |
| `scripts/lib/postgres-audit-archive-bundle.mjs` | Ed25519 v1 detached witness; SHA-256 exact bytes | First private suite consolidation; preserve witness schema, bytes and keys |
| `scripts/lib/mcp-occurrence-archive-bundle.mjs` | Ed25519 v1 detached witness, SHA-256, full trusted checkpoint | Same; preserve checkpoint and rollback checks |
| `scripts/validation/mcp-source-frontier-attestation.mjs` | Ed25519, canonical claim, expiry, SHA-256 proof reference | Same; no new authority or replay semantics |
| `scripts/validation/standalone-mcp-source.mjs`, `standalone-mcp-source-oracle.mjs`, `scripts/evidence/independent-provider-host-slo.mjs` | Ed25519 evidence/fixture signing and verification | Inventory separately; keep independent verifier/oracle independence |
| `scripts/lib/github-webhook.mjs` | Provider-defined HMAC-SHA256 | External protocol; do not change provider format |
| `scripts/lib/generic-runtime-wake.mjs` | HMAC-SHA256, timestamp and canonical v1 packet | Existing receiver contract remains pinned; future versioned MAC policy |
| `scripts/lib/mcp-occurrence-archive.mjs`, audit proofs, PG store | SHA-256 hash chains/checkpoints and references | Preserve old chains, require reviewed transition anchors |
| `src/intelligenceProtocol/canonical.ts` and callers | SHA-256 canonical deterministic IDs and fingerprints | Never globally replace digest; map persistence/identity semantics |
| `scripts/lib/v011-*`, evidence and artifact verification | SHA-256 snapshot/identity/proof checks | Preserve legacy replay and existing byte compatibility |
| UUID/random values | Native platform CSPRNG | Retain platform implementation |
| MCP/HTTP TLS, OAuth, PG TLS, npm provenance, key storage | Host/infrastructure/protocol dependencies | Inventory inherited capabilities; no SDK replacement of TLS or key custody |

The Pattern v2 signature contract is a persisted identity compatibility marker,
not an asymmetric signature format. Do not treat digest IDs as interchangeable
with cryptographic authenticity proofs.

## Source-pinned semantic review: identity, integrity and inherited crypto

Audit base: `d81b4dcae5ef290085ab242174454532c0bed4ab`. This is a bounded semantic review of
the following actual source call sites and lockfile, not a disposition of
every lexical candidate or an audit of deployed provider binaries. Line
numbers refer to this immutable commit.

| Source / call sites | Semantic purpose | Migration rule |
| --- | --- | --- |
| `src/intelligenceProtocol/canonical.ts`: `sha256Hex` | Public canonical JSON and WebCrypto SHA-256 helper; its callers span several distinct purposes | Do not replace globally or change canonicalization |
| `src/composite/engine.ts`: 539, 1037; `src/composite/runtimeSupport.ts`: 34, 78 | Persisted 24-hex match, buffer and deadline identifiers | Preserve inputs, truncation and namespace; a changed ID can bypass dedup or orphan deadlines |
| `scripts/lib/composite-wake-coordinator.mjs`: 11; `scripts/lib/trigger-control-plane.mjs`: 37; `scripts/lib/trigger-planner.mjs`: 299 | Deterministic scoped identifiers and planned trigger identity | Preserve existing derivations and downstream lookup compatibility |
| `scripts/embedded-host-kit.mjs`: 310–332 | Public deterministic receipt ID, default 32 hex characters, configurable 8–64 | Preserve host-selected length, namespace and wake binding; short values are identifiers, not authentication tokens |
| `scripts/lib/mcp-events-client.mjs`: 323–330 | 24-hex MCP subscription identity, keyed by connection, event and stable arguments | Preserve source continuity and subscription lookup; no implicit re-key |
| `scripts/lib/derived-event-coordinator.mjs`: 113, 225; `scripts/lib/derived-contract-registry.mjs`: 42; `src/mcpEvents/consumer.ts`: 26 | Derived event IDs, payload consistency fingerprints and schema fingerprints | Preserve dedup and contract matching; payload digest does not authenticate source or authorize execution |
| `src/intelligenceProtocol/audit.ts`: 59, 96; `scripts/lib/audit-proof-window.mjs`: 57 | SHA-256 audit chain and proof verification against checkpoint | Keep v1 byte semantics; a new signed anchor requires explicit versioning and trusted old head, not a rewritten chain |
| `scripts/lib/postgres-event-store.mjs`: 621, 1299, 1691 | PostgreSQL hashtextextended for advisory lock keys | Non-cryptographic coordination, not authentication; changing lock mapping across mixed workers can break fencing |
| Same PG store: 2007–2021, 2643, 3183–3220 | Source inventory, cursor/snapshot and authority/frontier reference digests | Preserve proof and scope bindings; hashing a cursor/epoch is not independent proof of source completeness |
| `scripts/lib/postgres-semantic-admission.mjs`: digest uses; `scripts/lib/semantic-provider-usage-reconciliation.mjs`: digest uses | Reservation/provider request and usage reconciliation identities | Preserve idempotency and budget accounting; do not rotate a digest algorithm as if it were a signing key |
| `scripts/lib/causal-timeline.mjs`: 19 | Truncated SHA-256 observability reference | Pseudonymous correlation only, not anonymity or an authorization credential |
| `scripts/lib/github-webhook.mjs`: 3–19 | Provider-defined HMAC-SHA256 raw-body authentication and strict constant-time check | Preserve provider wire contract; key rotation at provider/receiver; no algorithm supplied by event body |
| `scripts/lib/generic-runtime-wake.mjs`: 30–42; `scripts/lib/wake-signature.mjs` | EI v1 timestamp + canonical packet HMAC-SHA256; receiver wire contract | Keep v1 verification and freshness policy; future negotiated version requires trusted receiver policy, not sender fallback |
| `scripts/validation/artifact.mjs`: 7–9, 19–21 | SHA-256 sidecar checksum | Integrity relative to a trusted checksum only; not a signature, even with timing-safe comparison |
| `scripts/validation/host-reference-integration-cost.mjs`: 20 | SHA-1 Git blob identifier reproduction | Retain Git object compatibility; never treat SHA-1 as a new independent security proof |
| `scripts/lib/pattern-v2-signature-contract.mjs` | Persisted semantic compatibility marker, not a public-key signature | Never forge marker or change it in a populated store to bypass refusal |

Full SHA-256 digest outputs and truncated IDs have different collision
properties. Do not equate 24 hex characters (96 bits of output) with
256-bit cryptographic strength. Do not retroactively label old digest IDs as
post-quantum authentication. No existing hash is changed in this review.

### Dependency and deployment responsibility

The pinned `package-lock.json` at the audit base resolves these relevant
direct and inherited components:

| Component | Pinned version | Responsibility and evidence gap |
| --- | --- | --- |
| Node.js | minimum 22 (not a pinned deployment binary) | WebCrypto, OpenSSL, native CSPRNG, TLS; inspect actual Node/OpenSSL/provider build at deployment, not just engine range |
| `@modelcontextprotocol/server` and `core` | 2.0.0 | MCP server/protocol dependency; transport/auth configuration and host authority remain separate |
| `@modelcontextprotocol/client` | 2.0.0, dev dependency | Reference/test client path; lockfile includes `jose` 6.2.12 and PKCE challenge dependency. Not evidence of a particular production host OAuth/JWT algorithm |
| `pg` | 8.16.3 | Inherited database authentication/TLS and client transport; actual server/client configuration and negotiated algorithms require evidence |
| `pg-cloudflare` | 1.4.1, optional transitive | Platform-specific transport candidate; presence in lockfile does not prove selection or use |

For real deployments, inventory both endpoints, certificate/key chain,
negotiated TLS/DB authentication, actual dependency and provider versions,
key custody/rotation and the retention lifetime of signed archives.
Record only sanitized algorithm/version/policy metadata, not credentials,
private keys, payloads or raw connection URLs. EI must not claim control
of host OAuth, managed database TLS or provider certificates.

### Remaining inventory acceptance

The lexical CI inventory is the discovery baseline; this review covers
principal identity, MAC and inherited-dependency boundaries, not every
candidate. Remaining call-site classification includes the complete
archive/recovery/evidence surface, independent oracle/fixture segregation,
all random and key-handling uses, and actual inherited implementation and
deployment evidence. Keep acceptance 1 and 6 open until the respective
scope is validated. Existing v1 signatures, hash chains, persisted
identities, dependency versions and public APIs remain unchanged.


## Archive, recovery and authority inventory — second semantic pass

Immutable reviewed source: `5105464227695ac0f710324bf7b49d2dcc2eccd6`.
The following are source call sites, not generic algorithm names. The
discovery scanner now includes Go oracle sources, Go module manifests and
relevant deployment configuration; the CIRCL interoperability oracle is
test-only and was previously outside the scanner's extension allowlist.

| Source at reviewed revision | Purpose and primitive | Transition invariant |
| --- | --- | --- |
| `scripts/lib/mcp-occurrence-archive.mjs`: 7, 13, 41 | SHA-256 genesis and chained occurrence commitments; exact JSON array includes schema, scope, previous hash and payload | Preserve v1 chains and scope; a trusted checkpoint is required; digest alone does not authenticate provenance |
| `scripts/lib/mcp-occurrence-archive-bundle.mjs`: 216, 229–230, 282, 319 | v1 witness signs checkpoint, key ID and archive bytes digest with Ed25519; SHA-256 binding | Preserve exact witness bytes, key selection and archive validation; independent new evidence must not overwrite v1 |
| `scripts/lib/postgres-audit-archive-bundle.mjs`: 174, 195, 235, 249–255 | v1 audit archive witness and SHA-256 content integrity; caller-provided trusted key | Preserve old signed transcript and checkpoint verification |
| `scripts/lib/mcp-occurrence-archive-restore.mjs`: 104–105 | SHA-256 digest of trusted checkpoint JSON for restore evidence | Preserve the restore contract; no automatic digest migration or recovery activation |
| `scripts/lib/postgres-pipeline-raw-evidence.mjs`: 139–151 | Saved raw bytes and reopened receipt list SHA-256 evidence; random UUID temporary path | Digest is not a trusted external receipt or signature |
| `scripts/lib/v011-jsonl-upgrade-preflight.mjs`: 37, 174, 247 | Per-file SHA-256 and aggregate snapshot binding for diagnosis/reset authorization | Preserve snapshot bytes and sorted manifest; no marker rewrite |
| `scripts/lib/v011-legacy-receipt-source-fence.mjs`: 15, 51, 277 | Archived event-content collision detection, sorted event-ID set SHA-256 | Preserve replay fence and external source attestation; a matching digest does not prove complete replay |
| `scripts/lib/v011-offline-reset-reconciliation.mjs`: 23, 335, 351, 569, 597 | Historical receipt and archived event ID commitments; scoped offline reset journal | Preserve receipt and source bindings; never claim lossless recovery |
| `scripts/lib/postgres-event-store.mjs`: 3800, 3877, 4064 | Persisted predecessor integrity, audit checkpoint validation and full chain verification | Keep v1 canonical JSON and digest; protect independently trusted checkpoint |
| `scripts/validation/mcp-source-frontier-attestation.mjs`: 10, 73, 75, 84–86 | Signature verification, proof reference and scope/arguments digests | Preserve independently trusted key and canonical claim/expiry; no sender fallback |
| `scripts/validation/standalone-mcp-source.mjs`: 8, 25, 71, 110, 216–217, 244, 262–265 | Independent fixture source hash chain, private key import, frontier attestation and constant-time bearer comparison | Preserve separate oracle and fixture trust domain; not deployed provider evidence |
| `scripts/validation/standalone-mcp-source-oracle.mjs`: 3, 32, 75, 81–82 | Separate proof verifier and SHA-256 bindings | Never replace independent oracle with implementation under test |
| `scripts/evidence/independent-provider-host-slo.mjs`: 10, 23–28 | Independent evidence signature and public key fingerprint | Keep verification independent; no production certification inferred |
| `scripts/validation/openai-responses-provider.mjs`: 10, 48, 138, 163, 197, 206 | Provider request bearer credential, candidate and response-ID digest for reconciliation | Host/provider owns credential and transport; hashes not proof of provider usage |
| `scripts/evidence/crypto-pinned-history.mjs`, `crypto-renewal-chain.mjs`, `crypto-envelope-v2.mjs`, `crypto-experimental-suites.mjs` | Private SHA-384 commitments, Ed25519/optional ML-DSA-65, separately pinned authority and renewal verification | Unpublished; no state ID or public format migration; independent trust inputs mandatory |

### Randomness and key custody

At the same source revision, `randomUUID()` is used for exclusive temporary
paths in archive bundles (69 / 84), raw evidence (151), gap journal (110),
reset journal (509) and Pattern marker (61); worker identities in
`composite-wake-coordinator.mjs` (29) and
`trigger-control-plane.mjs` (157); and PostgreSQL migration claims
(513, 971, 1095). These are uniqueness/ownership coordination tokens, not
proof of authorization. Retain native CSPRNG; preserve persistent worker
and claim semantics. Reference benchmark/random fixture generation and
ephemeral capability probes are separate from production signing keys.
Private keys in legacy witness/standalone validation callers are
host-provided PEM; native crypto import and operation are suite-restricted.
Do not place operational keys in CI, inventory artifacts, or an EI-owned
global keystore. Future delegated signer APIs require explicit reviewed
purpose, scope, key, suite and message authorization.

### MAC, transport and inherited dependencies

The exact `scripts/lib/generic-runtime-wake.mjs` (30–42) v1 MAC covers
timestamp + canonical packet; `wake-signature.mjs` defines the unchanged
canonicalization. The sender checks HTTPS or explicit loopback HTTP in
configured targets (61–70); the host receiver owns freshness/replay and
shared-secret rotation. `github-webhook.mjs` (10, 19) verifies the provider
raw-body HMAC and constant-time comparison. Neither protocol is a free
choice of algorithm. Do not send alternative MACs or change wire prefixes
without a distinct, independently selected receiver protocol.

`scripts/service.mjs` (1, 56, 140–155) is a reference HTTP listener using
a configured bearer token; TLS termination and trusted ingress are
deployment responsibilities, not implemented TLS at this listener. Its
ordinary string comparison is not a claim of constant-time authentication.
`scripts/lib/postgres-event-store.mjs` (200–241, 4070) uses a caller-supplied
pool; actual PostgreSQL transport and server authentication are owned by
that pool's configuration and host deployment. Embedded MCP connections
are host-owned. A loopback fixture, an HTTPS URL, a successful database
query or package lock is not negotiated TLS evidence.

Lockfile blob `7616b4d38e1fdb5efac7cca7e4ef5b03755c920a` pins
MCP client/server/core 2.0.0, jose 6.2.12 and pkce-challenge 5.0.1
(client dev-only paths), pg 8.16.3, pg-connection-string 2.14.1,
pg-pool 3.14.0, pg-protocol 1.16.1 and optional pg-cloudflare 1.4.1.
Node 24.22.3/OpenSSL 3.5.9 and CIRCL 1.6.5 were actually observed in
native test CI (#462/#466), not inferred from a manifest. CIRCL is a
separate test oracle, not a shipping dependency. A specific production
TLS cipher, certificate chain, PostgreSQL SCRAM/TLS state or OAuth
algorithm cannot be inferred. No production endpoint, private credentials
or TLS settings were read or modified.

Remaining inventory work: disposition all executable candidate sites
(including validation tooling and transitive implementations), actual deployed endpoint negotiation evidence where applicable. A separate
machine-checked selected-boundary coverage manifest is now available:
`docs/evidence/crypto-reviewed-boundaries.json` pins selected file-level notes to
exact Git blob IDs from the second audit baseline. The scanner reads the
manifest from the same immutable checked-out Git tree, reports exact,
stale and absent notes and lists candidate paths lacking exact notes by
scope. Exact matches mean only that the noted boundary's bytes have not
changed, not that every call site in the file was audited. The report's
`semanticAuditComplete` flag remains false. These remain gaps rather than
false claims of completeness. No persisted hash chain or third-party
wire contract changes are proposed.


## Runtime candidate disposition (third source-pinned pass)

Source: `431604fa75ba84ab00609aabb4398ff24f1db8be`. The ten remaining runtime lexical candidates
from the previous inventory are now annotated: CLI authentication help,
trigger inspection wake ID, observability credential redaction, legacy
startup marker/provenance, Pattern evaluator's exact candidate identity,
embedded receipt type declaration, both public archive witness type
declarations, exact MCP gap-state encoding and the TypeSafe evaluator's
HTTPS default/bearer request. The latter permits a caller-provided URL
and fetch implementation: actual transport trust is a host concern and
must not be inferred from the default URL. The gap snapshot is exact
sorted JSON, not a cryptographic digest. Pattern semantic signatures
and provenance labels do not establish origin authenticity. The
declaration files describe the legacy contract rather than performing
cryptographic operations.

The coverage report now emits candidate paths without exact notes by
scope to make gaps actionable directly from CI logs (no raw source or
credential values). All existing runtime candidates have a file-level
disposition; this is not proof of complete semantic or transitive
coverage. In particular lexical discovery can miss wrapper calls,
aliases and new language-specific primitives. To guard against that
specific blind spot, include the public `sha256Hex` helper in discovery
and annotate its re-export boundary separately. The source-pinned
manifest records exact notes only, never automatic approval of a
changed source blob. Independent test oracles remain separate.

## Infrastructure, package and example boundary pass

Source: `ff1a0070c7477331b2fbcc3c807617a294c921a6`. All 26 infrastructure candidates from the
#471 inventory, the root package manifest candidate and three example
candidates are classified by exact blob. Loopback database workloads and
disposable S3 Object Lock do not establish production TLS or custody.
Registry schema URLs are metadata only. The package lock remains a
separate version/identity record rather than a lexical source candidate.
The published package and its public interfaces are unchanged.

#471's final isolated transport experiment observed Node 22.23.5,
OpenSSL 3.5.9, pg 8.16.3, PostgreSQL 16.16 and TLS 1.3 with
TLS_AES_256_GCM_SHA384. Peer certificate verification, SCRAM policy and
plaintext rejection, store write and cold-pool reopen/dedup passed;
wrong CA, wrong hostname, plaintext and wrong password were refused.
See [exact-head CI](https://github.com/sarooo17/event-intelligence/actions/runs/47826550724/job/146654273493).
This is host-owned isolated transport evidence, not production
negotiation, PQ transport or independent deployment certification.

Release OIDC and source-version approval are separate trust boundaries.
The earlier release workflow downloaded the MCP publisher from latest
without the SHA-256 pin already used in launch CI. Both workflows now use
one shared installer for the exact v1.8.6 Linux amd64 asset, verify its
SHA-256 before extraction and reject non-HTTPS downloads and redirects.
This addresses the identified bootstrap gap without publishing or changing
historical releases. The checksum pin is integrity evidence, not an audit
of the upstream executable. Other inherited tool versions,
transitive implementation and actual deployment controls remain distinct
evidence requirements.

## Operator and validation tooling boundary pass

Source: `c57e663a6ae64b1d6f7ff81c7629b6aba1e8edbe`. The 51 previously unannotated operator/evidence/
validation candidates from the #472 inventory now have selected exact
blob notes, distinguishing cryptographic primitives and witness/oracle
callers from ordinary checksums, semantic provenance, metadata, credential
forwarding, and temporary identity generation. SHA-1 in the host adapter
cost tool reproduces Git blob IDs only. Raw artifact hashes and CI source
references do not authenticate the evidence's producer. Preserve the
independent source oracle, existing v1 transcript and explicit host-owned
credential/TLS boundaries. No production service or private credential
was accessed for this review.

Evidence tools include both shipped validation paths and repository-only
experiments; packaging and deployment ownership remain distinct. The
manifest is a bounded file-level disposition of detected candidates, not
a comprehensive call-site audit. New or changed source blobs require
fresh notes. Test/conformance candidates and installed dependency evidence
remain separately accounted for. The scanner deliberately reports
`semanticAuditComplete:false`.

## Package boundary and fixture disposition

The source inventory includes test and conformance code deliberately.
A lexical candidate in a test does not imply a shipping primitive.
The private package-boundary check compares the actual built npm dry-run
file list with each source-pinned candidate and its expected TypeScript
output path. It keeps unannotated, unshipped test paths distinct from exact
review notes; shipped conformance files and other unresolved candidates
remain visible. The test refuses shipping private crypto evidence
experiments or test trees. It does not mark unshipped files as semantically
reviewed, prove actual runtime reachability, authenticate a package tarball,
or silently approve a new/changed source blob. Missing notes are reported
for release review, not a new general branch-protection policy. Existing
release-specific gates remain in force.

## Private suite boundary

The current change resolves the only reviewed signature suite (Ed25519) from
a trusted constant pinned by each legacy v1 format. A private implementation
uses Node crypto; no runtime configuration, algorithm negotiation or public
package export is introduced. Existing domain checks, message construction,
base64 encodings, key inputs, checkpoint bindings and expiry stay in their
original callers. Test vectors and old-format interoperability guard this
refactor. Do not route an independent oracle through the same shared verifier.

## Transition design (private prototypes and remaining work)

- Fixed versioned, purpose-specific evidence envelopes: protect format,
  suite, exact key identity, purpose, scope, checkpoint and payload in the
  signed transcript. Do not let an untrusted envelope define trust policy.
- Resolve trusted keys by externally configured purpose/scope/key ID/suite;
  avoid exposing private key material to EI where a host signer can be used.
- Permit only explicit reviewed suites and capability probes. Unsupported
  mandatory algorithm fails closed. No fallback from required PQ or hybrid
  verification to classical-only. No generic caller-supplied crypto provider
  with arbitrary algorithm strings.
- Plan independent key rotation/revocation, historical verification policy,
  time/checkpoint anchors and evidence renewal. Old artifacts remain immutable.
  Renewal after compromise cannot establish historical authenticity by itself.
- Start with optional ML-DSA-65 evaluation under FIPS 204; require native or
  vetted provider support, reference vectors, cross-implementation tests,
  size bounds and downgrade/stripping tests before shipping. Node >=22
  baseline remains; Node 24.6 introduced native ML-DSA signing/verification,
  but capability must be checked, not assumed from the version string.
- A hybrid transition is explicit policy requiring both signatures over an
  unambiguous transcript. A missing required signature fails verification.
  Do not treat a list of signatures as an implicit OR.

No changes to logical wake/event/match/receipt IDs, PostgreSQL schema,
recovery markers, published release artifacts or existing public exports.
Any future public contract requires separate review and release qualification.

## References

- NIST CSWP 39-upd1, June 29, 2026:
  https://doi.org/10.6028/NIST.CSWP.39-upd1
- FIPS 204: https://csrc.nist.gov/pubs/fips/204/final
- Node crypto: https://nodejs.org/api/crypto.html
- RFC 8032: https://www.rfc-editor.org/rfc/rfc8032
