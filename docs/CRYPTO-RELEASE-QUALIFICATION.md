# Crypto capability qualification for the eventual broader release

Status: preparation only. No release candidate exists. This document does
not authorize publication, tag creation, version changes, public crypto
exports, deployment, migration, or a change to an existing readiness ledger.

## Product decision and source boundary

Issue #453 acceptance 7 is version-specific qualification, not a feature
completion checkbox. Crypto readiness alone cannot authorize 2.0.0.
The product owner intends other features in the broader release and must
explicitly approve its exact scope and version. The historical stable
1.1.0 ledger, tag, artifact and consumer pins remain immutable. Review
evidence from earlier commits must not be copied as approval of later
source. A private profile name is not an SDK version.

Current source baseline: `65ae6e6ae41d2c6f59f3eaf29f880d01bb1b816f`. This is a progress snapshot,
NOT a qualified release candidate. All release-specific items below are
blocked until supported by evidence on the eventual source and artifact.

## Candidate gates

| Gate | Required evidence at eventual candidate | Current disposition |
| --- | --- | --- |
| Product scope | Explicit approved version, feature list and compatibility policy | Blocked: broader features not frozen |
| Public format | Reviewed exact protocol/profile, domain separation, externally selected signer policy, policy identity, strict parsers and bounds; no ambiguous schema fallback | Blocked: private experiments only |
| Protocol review | Source-pinned independent review by reviewer other than author, findings resolved on final candidate; reviewer identity and scope recorded | Blocked: automated review and independent test implementations are not independent human protocol approval |
| Capability | Actual supported native/provider versions, known-answer and cross-provider evidence, all-required hybrid tests and unavailable-suite refusal; legacy Node 22 supported | Re-run required |
| Lifecycle | Version-specific authenticated policy history, trusted key custody, freshness, rollback/revocation/compromise and renewal boundaries; separate authenticated authority | Re-run and host integration qualification required |
| Existing wire/state | Exact published v1 witness and MAC compatibility, stable identifiers and chain verification; if any persisted format changes, migration/recovery/rollback with explicit authorization and separate evidence | Re-run required; no migration proposed |
| Package surface | Actual packed-file and export checks, exact locked dependencies, no accidental private experiment exports; source-bound inventory reviewed for drift | Re-run required |
| Security/operations | Explicit host trust assumptions, no new signing/replay authorization from verification, no production PQ/TLS or certification claim without corresponding deployment evidence | Blocked pending final scope |
| General release | Final exact-head CI, release-specific attestation ledger, source/artifact identities, all required approvals and operator authorization through existing policy | Blocked; do not run publication |

The choice to ship no public crypto profile is a separate product decision.
If chosen, the release notes must say which capability remains private;
do not claim a public, independently reviewed protocol or production PQ
readiness from repository experiments.

## Existing evidence to revisit

- #454 and #476: version-pinned Ed25519 suite, actual published 1.1.0
  compatibility; [legacy probe](https://github.com/sarooo17/event-intelligence/actions/runs/47853423021/job/146747848159).
- #458/#459/#462: native ML-DSA-65, public ACVP sample vectors and
  independent CIRCL interoperability, not FIPS/ACVP certification.
- #465/#466/#467: historical-policy verification and append-only renewal;
  [external RFC3161 witness](https://github.com/sarooo17/event-intelligence/actions/runs/47719414504/job/146303325367)
  on synthetic exact anchor bytes. No external policy freshness authority
  or durable external anti-rollback service proven.
- #469: standard General JWS experiment; default any-valid-signature
  behavior is not an all-required hybrid policy; no public selection.
- #471/#474: isolated PostgreSQL TLS and actual installed dependency
  inventory; no production key exchange, SCRAM-PLUS or PQ TLS claim.
- #475/#477: selected source-pinned file dispositions and actual package
  membership, not complete semantic or transitive audit.
- #473: pinned publisher artifact bootstrap, no publishing action.

A future candidate record must bind at least exact commit/tree, package
name/version and tarball digest, public profile and trust assumptions,
dependency/runtime versions, evidence job/artifact references with retention
or durable copies, independent reviewer and findings disposition, required
readiness attestations and explicit operator approval. If any relevant
source or artifact changes, reassess and obtain fresh approval. Do not
change `v1-readiness.json` or the already-published 1.1.0 ledger; introduce
a separately reviewed release-specific policy when the product owner
defines the candidate.

## Independent protocol review handoff

The reviewer must inspect exact candidate source and independently
reproduce the transcript (not rely on the tested verifier as oracle).
Review scope: schema discrimination; exact-byte canonicalization and
duplicate/unknown fields; algorithm/key identity and cross-purpose or
cross-scope substitution; policy revision/digest, same-key policy replay
and stale pin handling; all-required hybrid stripping; input/resource
bounds; trusted versus untrusted inputs; key lifecycle and authority
separation; renewal and original byte preservation; actual package
surface. Include negative evidence and limitations. A review of primitive
interoperability alone does not establish protocol correctness.

For each finding record severity, affected source/commit and a
reproduction or rationale, fix or documented accepted risk, and re-review
at the exact final commit. A separate independent human review remains
outstanding. Do not mark the gate passed with an author-authored checklist,
a generic automated PR summary or an invented reviewer identity.

## Release prohibition

This document is informational, not an executable release gate or an
approval. Existing protected branches and manual publication controls
are unchanged. Do not publish, dispatch release workflows, bump version,
edit historical attestation rows or update downstream pins as a result of
this document. Acceptance 7 remains open until the broader actual release
candidate is qualified and explicitly approved.
