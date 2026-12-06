# Cryptographic agility: scoped design and inventory

Status: design and first private compatibility slice; not a new release, a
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

## Private suite boundary

The current change resolves the only reviewed signature suite (Ed25519) from
a trusted constant pinned by each legacy v1 format. A private implementation
uses Node crypto; no runtime configuration, algorithm negotiation or public
package export is introduced. Existing domain checks, message construction,
base64 encodings, key inputs, checkpoint bindings and expiry stay in their
original callers. Test vectors and old-format interoperability guard this
refactor. Do not route an independent oracle through the same shared verifier.

## Proposed subsequent design (not implemented)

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
