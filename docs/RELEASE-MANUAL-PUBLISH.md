# Explicit npm release authorization

Issue [#50](https://github.com/sarooo17/event-intelligence/issues/50).

Publishing `mcp-event-intelligence` to npm is now **manual-only**, even
when `package.json` changes on `main`, a test command changes, or a tag
is pushed. The `Publish npm` workflow supports one entrypoint:

1. Open GitHub Actions → `Publish npm` → `Run workflow`.
2. Select **main** and supply exact confirmation `publish`.
3. The job rejects every other event/ref/input combination before
   installing dependencies, packing, or publishing.
4. Existing checks remain mandatory: manifest consistency, `npm run check`,
   `npm run pack:check`, and registry existence check.
5. An already-published **stable** version is rejected before publication;
   the workflow must not succeed as a no-op and accidentally trigger `Release`.

**Why fail instead of skip?** The existing `Release` workflow listens for a
successful completion of `Publish npm`. A skipped job can appear successful
and must not accidentally trigger a follow-on GitHub/MCP registry release.
Invalid operator input causes a failed job.

This is a *control-plane gate*, not automatic validation of semver intent,
source-to-tag compatibility or production readiness; owners must review
those separately. Never publish a version merely to make a fork's CI green.

## Stable v1.0.0 manual evidence fence (#41)

**Historical result:** `1.0.0` was successfully published on **2026-11-11** under npm `latest` ([publish run](https://github.com/sarooo17/event-intelligence/actions/runs/43035988681)), and the [subsequent release run](https://github.com/sarooo17/event-intelligence/actions/runs/43036379159) published MCP Registry `1.0.0` and the immutable `v1.0.0` tag. The following rules document the validated *release gate*, not a pending authorization. Do **not** republish `1.0.0`; future stable versions require their own reviewed policy and source signoffs.

For any stable major version >=1, the manually dispatched `Publish npm`
workflow fails closed **before any npm publication** unless the nine required
SDK gates in `docs/releases/v1-readiness.json` satisfy the strict exact-source
review check. The checker receives the real checked-out commit, requires every
approved gate to pin its earlier reviewed source commit, verifies Git ancestry
and refuses **any changed file outside the readiness ledger** since approval.
The source already reviewed must include exact package/lock/Registry identity,
compatibility notes, frozen release workflows, tests and ABI. After that,
only a ledger-only signoff PR may be merged without invalidating approvals.

The canonical npm version is parsed **before channel selection**, rejecting
SemVer build metadata (including deceptive `1.0.0+build-foo`), malformed
aliases and leading-zero versions. The reviewed stable policy admits
**exact `1.0.0`**, **exact `1.1.0`**, and **exact `1.1.1`** only. `1.0.1`,
`1.1.2`, `1.2.0`, `2.0.0` and every other stable still fail with
`EI_FUTURE_STABLE_POLICY_REQUIRED`. That list is not a SemVer range, and
`1.1.1` does not inherit the 1.0.0 or 1.1.0 ledger. `Publish npm` runs the
version-scoped `--strict` ledger for **every** version. An unsigned
`1.1.1` ledger, a missing ledger, an unknown version, or a tree whose
`package.json` still says `1.1.0` while the source has drifted fails
before `npm publish`. An already published stable version, including a
future attempt to publish `1.1.0` or `1.1.1` twice, is refused rather than
treated as a successful no-op.

## Published stable 1.1.0 and prepared stable 1.1.1

`1.1.0-next.0` is the published npm `next` artifact at commit
`a66181733e81c79ad7f547b4b106e3520c13b39b`. Its readiness ledger and
compatibility note are historical. Do not edit them, transfer their
approvals, or republish that version. Stable `1.1.0` is the published npm
`latest` and MCP Registry version until an operator publishes a later
stable version.

`1.1.1` is the prepared stable package identity. `safe-release-channel`
selects npm `latest` for that exact version, then `--strict` reads
`docs/releases/1.1.1-readiness.json`. Every row is `blocked`. Published
1.0.0 signoffs, published 1.1.0 signoffs, published 1.1.0-next.0 signoffs,
and the closed unmerged 1.1.0-next.1 approvals do not transfer. The
retired files `docs/releases/1.1.0-next.1-readiness.json` and
`docs/releases/1.1.0-next.1-compatibility.md` stay historical. The
published `docs/releases/1.1.0-readiness.json` stays historical. Manual
dispatch still requires `main`, confirmation `publish`, and
`expected_version` equal to the checked-out package version.

`server.json` repeats `1.1.1` so a mismatched identity fails closed. MCP
Launch Check validates that stable descriptor with `mcp-publisher validate`
and does not publish it. The published Registry entry remains `1.1.0`.
`Release` still runs only after a successful `Publish npm` on `main`, and
it repeats the strict source gate before any Registry write or tag.
Prereleases remain on `next` and do not meet the stable Registry path.
Integration CI may record the blocked 1.1.1 ledger and must still run
package, compatibility, security, clean-room, packed export, PostgreSQL
and container checks. Only publication stays blocked.

The separate `Release` workflow now starts exclusively after a successful
`Publish npm` workflow on `main` (no push-based release of workflow edits).
It repeats the strict source gate before creating any stable MCP Registry
entry, tag or GitHub Release. A manual stable publish that finds an existing
version fails rather than reporting a successful no-op that could trigger a
secondary release workflow. Prereleases remain on `next` and do not meet
this stable requirement. The earlier `0.12.0-next.1` preview remains a historical npm artifact; stable `1.0.0` has already shipped.

The [nine-gate review dossier](releases/v1-review-dossier.md) lists reusable
implementation evidence and the completed source-pinned v1.0.0 release history. Neither the dossier,
a green unit test, nor the presence of evidence URLs authorizes publication.

## Safe npm tags

The manually confirmed publish job selects `--tag next` whenever the
package semver contains a prerelease identifier (`-next.0`, `-rc.1`, etc).
Only stable semver versions can select `--tag latest`. This prevents an
integration candidate from changing what unsuspecting users install with
`npm install mcp-event-intelligence`. The npm registry existence check
still prevents overwriting an already published version.

## npm prerelease vs. stable MCP Registry

The official MCP Registry publisher does **not** currently accept a
prerelease string like `0.12.0-next.1` in `server.json`. Consequently a
candidate may be published to **npm next** but may not claim MCP Registry
compatibility or create a stable GitHub release. `MCP Launch Check` still
tests stdio and the actual packed npm artifact and checks full release
identity; only the unsupported remote Registry semantic validator is
suppressed for a prerelease version.

`Release` classifies the completed npm publish by semver. On prerelease
versions, **all** MCP Registry and stable GitHub release steps are skipped.
Stable versions retain every remote validation and publication gate.
The npm publisher still uses the configured Trusted Publishing workflow,
requiring `main`, the exact `publish` confirmation and an additionally
supplied `expected_version` equal to the checked-out package version.
