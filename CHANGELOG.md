# Changelog

## [Unreleased] - v1.2.0 (draft)

- Draft host compatibility contract for offline 0.11.0 → 1.2.0 recovery. Current source identity remains prepared `1.1.1`. Published npm `latest` and MCP Registry remain `1.1.0`. This entry does not publish, tag, bump the package version, or change consumer pins. See [1.2.0 compatibility](docs/releases/1.2.0-compatibility.md).
- Additive per-`wakeId` receipt history counts (`deliveryHistoryRows`, `distinctWakeIds`, `distinctDeliveredReceipts`, `conflictingDeliveredReceipts`) and fail-closed `CONFLICTING_DELIVERED_RECEIPTS` refusal in `stageLegacyWatchesPaused`. Last-write-wins inventory fields remain. `safeToResumeOrDeploy` stays false.
- Interrupted staging candidate ownership: `inspectLegacyStagingCandidate` classifies leftovers without mutation; `discardIncompleteLegacyStagingCandidate` removes only an incomplete-owned candidate matching the expected snapshot.
- Intended public host-neutral recovery bridge export `mcp-event-intelligence/host/bridge`. Unpublished Slice S3 currently proposes `./host/recovery/bridge`. Packed consumers must not import repository-only paths. `./host/recovery` remains the four-export offline surface.
- Packaged `mcp-event-intelligence recovery` CLI: `preflight`, `receipts`, `diagnose`, `candidate inspect`, and `candidate discard --yes`, with inventory commands exiting 2. No recovery command resumes watches.
- Host note for Muffin `muffin ei-legacy`: reconcile per-wake receipts against the durable Turn ledger, inspect leftover staging candidates, and discard only incomplete-owned leftovers. Experimental crypto (#481, #453) is excluded. Optional certifications (#376, #317) remain optional.

## [1.1.1] — prepared stable identity (not published)

- Package, lockfile and `server.json` identity is stable `1.1.1`. Published npm `latest` and MCP Registry remain `1.1.0`. Published npm `next` remains `1.1.0-next.0`. This entry does not publish, tag, or write the MCP Registry.
- Fail-closed JSONL startup now refuses any unmarked persisted store row, including MCP cursors, occurrences, event sources, derived contracts, partition leases and audit history, before writing `pattern-v2-signature-contract.json`. Source bytes stay unchanged. `diagnoseUnsupportedLegacyStartup` predicts `EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE` for those shapes. Genuinely empty stores still initialize. See [1.1.1 compatibility](docs/releases/1.1.1-compatibility.md).
- Thirteen public paths, Pattern AST wire `version: "2"`, trigger `protocolVersion: "0.2.0"` / `schemaVersion: "trigger.v0.2"`, PostgreSQL physical schema 1, and host conformance v3 are unchanged from published 1.1.0. This is not a live 0.11 upgrade.
- `docs/releases/1.1.1-readiness.json` has all nine mandatory and six optional rows blocked. Published 1.0.0, published 1.1.0, published 1.1.0-next.0, and abandoned 1.1.0-next.1 approvals do not transfer. After a future `latest` publication, `^1.1.0` and `^1.0.0` can select 1.1.1; no consumer pin changes here.

## [1.1.0] — prepared stable identity (not published)

- Package, lockfile and `server.json` identity is stable `1.1.0`. Published npm `latest` remains `1.0.0`. Published npm `next` remains `1.1.0-next.0`. This entry does not publish, tag, or write the MCP Registry.
- Thirteen public paths. Additive `mcp-event-intelligence/host/recovery` is offline only: read-only 0.11.0 JSONL inventory, snapshot-bound paused recreation, and `ABORT_AND_KEEP_OLD_RUNTIME`. `safeToResumeOrDeploy` stays false. No live 0.11 upgrade, signature-marker rewrite, lossless migration, or external-provider certificate. See [1.1.0 compatibility](docs/releases/1.1.0-compatibility.md).
- Opt-in Beta profile and tighter poll validation for malformed names and caps. Existing valid inputs on the 1.0.0 paths remain supported within the tested SDK scope. PostgreSQL physical schema stays 1.
- `docs/releases/1.1.0-readiness.json` has all nine mandatory and six optional rows blocked. Published 1.0.0, published 1.1.0-next.0, and abandoned 1.1.0-next.1 approvals do not transfer. After a future `latest` publication, `^1.0.0` can select 1.1.0; no consumer pin changes here.

## [1.1.0-next.1] — retired unpublished candidate (not a release)

- Superseded as the source identity by prepared stable `1.1.0`. The prerelease was not published. Its unmerged ledger approvals do not transfer. This entry does not publish, retag, or move npm `next`.
- Additive public export `mcp-event-intelligence/host/recovery`: read-only 0.11.0 JSONL inventory, snapshot-bound host-authorized paused watch recreation, and a fail-closed startup disposition that tells the host to keep the old runtime and store. `safeToResumeOrDeploy` stays false. No signature-marker rewrite, lossless migration, provider certificate, or exactly-once claim. Active replay and effect bridges stay repository-local. See [1.1.0-next.1 compatibility](docs/releases/1.1.0-next.1-compatibility.md).
- The candidate readiness ledger is blocked. Published 1.0.0 and 1.1.0-next.0 approvals do not transfer. `1.1.0-next.1` does not satisfy `^1.0.0`, is not npm `latest`, and is not an MCP Registry version.

## [1.1.0-next.0] — published npm `next` (historical artifact; do not republish)

- Intended npm `next` preview, subject to qualification and manual authorization; stable `1.0.0` remains unchanged.
- Opt-in MCP Events Beta profile and additive host cursor normalization helper; existing default and callback checkpoint semantics retained. Poll validation now rejects malformed names and invalid caps, including on the default profile.
- PostgreSQL wake claim/dispatch fencing fix; physical schema unchanged.
- Repository-local offline legacy recovery rehearsal only; no supported live migration or public recovery export. Draft discovery/poll evidence is not native push/webhook certification. See the [candidate compatibility and limitations](docs/releases/1.1.0-next.0-compatibility.md).
- `1.1.0-next.0` does not satisfy `^1.0.0`, is not npm `latest`, and is not an MCP Registry version. The candidate readiness ledger is blocked. This entry does not authorize npm, Registry, or a tag.

## [1.0.0] — 2026-11-11 (published stable SDK)

- **Published** `mcp-event-intelligence@1.0.0` to npm `latest` with signed provenance ([successful `Publish npm` run](https://github.com/sarooo17/event-intelligence/actions/runs/43035988681)); registered `io.github.sarooo17/event-intelligence@1.0.0` in the official MCP Registry and created immutable GitHub tag/release `v1.0.0` ([successful `Release` run](https://github.com/sarooo17/event-intelligence/actions/runs/43036379159)).
- Public runtime-neutral SDK with required `control(request)`, durable host-issued receipts and replay, Pattern AST v2, bounded source-aware explainability and opt-in semantic evaluation. Migration from `0.11.0`/`0.12.0-next.1` is **explicit**: stop shared writers, inspect/store signature markers, take a full verified backup, rehearse in a clone and select safe restore/reset; no silent in-place upgrade.
- PostgreSQL16 lossless **no-prune** event/match/audit/receipt retention, bounded reference crash/restart/recovery tests and operator rollback procedures; operator-managed storage growth remains necessary.
- **9/9 required bounded SDK gates** were technically source-attested for the immutable release by owner-delegated AI reviewers; this does **not** constitute independent human host security, provider finality, production HA/SLO or enterprise certification. [#317](https://github.com/sarooo17/event-intelligence/issues/317) and [#376](https://github.com/sarooo17/event-intelligence/issues/376) remain separate.
- No automatic Muffin/Artemis pin or deployment changes. See [v1 release notes](docs/releases/v1.0.0.md) and [compatibility/migration matrix](docs/releases/1.0.0-compatibility.md). Post-release documentation changes on `main` do not alter the published `v1.0.0` artifact.

## [0.12.0-next.1] — published to npm `next` (npm UI screenshot verified 2026-11-02)

- **Feature-complete generic SDK preview** after #47/#48/#49 closure;
  independent enterprise/production certification remains outside this
  npm prerelease contract.
- Versioned, bounded causal explainability and safe unknown-source finality
  handling, including real PG16 inspector evidence.
- Opt-in host-provided semantic classification with scoped caches and
  durable worst-case estimated call/token/cost admission limits; no
  external-provider invoice or remote cancellation guarantee.
- **Conservative no-prune PostgreSQL16 retention:** preserve source/dedup,
  audit, authoritative wake receipts and evidence; allow only safe terminal
  duplicate-history compaction. Add bounded operator-only full-stream,
  audit-chain, match/wake integrity preflight, contention/restart/negative
  gap/corruption and JSONB size-refusal tests. Indefinite storage growth is
  a documented trade-off, not production off-host archive.
- Intentionally stricter host receipt and approval semantics since the
  already published `0.12.0-next.0`: require actual host-issued receipt IDs;
  remove obsolete implicit confirmations/void-delivery success.
- Updated npm/package-lock/MCP metadata and
  [versioned compatibility matrix](
  docs/releases/0.12.0-next.1-compatibility.md). **Release only through
  manual GitHub Actions `Publish npm` on main with `--tag next`; this
  changelog entry alone does not verify the npm registry or certify stable v1 readiness.**

## Unreleased (v1.0 development)

### Versioned pre-v1 breaking-change and storage compatibility notes

- add [0.12.0-next.0 compatibility and operator-upgrade matrix](docs/releases/0.12.0-next.0-compatibility.md) documenting removed `authorize()`, conformance v3, current provider/trigger/Pattern versions, physical PG16 and independent candidate-signature markers, unsupported old inputs and recovery/rollback procedure;
- require a version-specific documentation drift check in CI and manual npm publish, verified against actual package exports, Node/MCP SDK versions and runtime schema/profile source constants. This is a prerelease documentation gate, **not** a stable v1.0 signoff.

### DX source-payload typing and packed headless reference

- add a **type-only**, optional `toTriggerPlan<Payload>()` overload for provider SDK/Zod-inferred top-level fields, scalar values and relevant operators; no runtime DSL or changes to the canonical parser/planner;
- add compile-positive and compile-negative TypeScript regression checks locally and against packed npm artifacts, plus a headless external consumer lifecycle/reopen reference. Untyped callers and downstream locked consumers remain unchanged.

### MCP Events poll page ingestion bounds

- reject `events/poll` pages exceeding host-configured `maxEvents` (1–500) before any occurrence append or cursor advancement; fail closed using `MCP_EVENTS_POLL_BATCH_LIMIT_EXCEEDED` and preserve retry from the previous cursor;
- retain valid full pages and multiple bounded pages, with negative/retry/cursor tests. Source arrays are snapshotted before asynchronous ingestion, so host-adapter mutations and custom iterators cannot bypass the cap; unsafe array entries and nested getters/proxies are rejected. The cap is per decoded page count, not transport body bytes.

### Remove deprecated boolean authorize hook (breaking)

- remove the old `authorize()` callback and `AuthorizationDecision` types from the embedded model-facing tools contract; `control()` is now the single required host-owned durable-mutation boundary;
- reject authorize-only integrations before exposing any tools; native host approval/interrupt exceptions propagate without legacy error wrapping;
- this is an intentional pre-v1 API removal. Muffin/Artemis exact package pins are unchanged; downstream code updates when its maintainer opts in.

### Host conformance v3 (breaking pre-v1 test interface)

- strengthen core conformance with a post-delivery restart + source event replay test; a new event must still yield a distinct wake/receipt;
- bump report identity from `event-intelligence.host-conformance.v2` to `event-intelligence.host-conformance.v3`;
- require `wakeId`, `runtimeReceiptId` and `readWakeReceipt(wakeId)` on conformance adapters so the restarted host must demonstrate authoritative durable EI receipt state rather than an in-memory delivery array;
- intentionally do not provide a v2 adapter shim; no change to the production wake transport or pinned downstream installations.

## [0.11.0] - 2026-10-05

### Transactional Postgres shared state

- add the public `mcp-event-intelligence/storage/postgres` adapter for authoritative shared state across independent runtime workers;
- persist triggers, lifecycle state, Pattern v2 matches/buffers, event sources, MCP cursors/occurrences, temporal deadlines, derived contracts/events, semantic decisions, wakes, wake delivery and audit in PostgreSQL;
- isolate every record, history stream, counter and lease by EI scope so tenant boundaries are enforced in database keys rather than post-query filtering;
- keep the SQL driver host-owned: `PostgresEventStore` accepts a `pg`-compatible pool instead of making PostgreSQL a mandatory dependency for all EI users.

### Distributed atomicity and recovery

- make wake claims transactional with row locks, lease expiry takeover and stale-owner rejection;
- make trigger-state, match, MCP cursor/dedup, deadline, derived-contract, semantic-cache and audit first-writer races database-serialized with transaction-scoped advisory locks;
- add distributed trigger/version/partition leases with atomic claim, renew, release and expiry takeover;
- preserve a single hash-linked audit order across concurrent workers;
- verify shared retry/dead-letter state and crash-style lease recovery across independent PostgreSQL pools.

### HA verification

- add a PostgreSQL 16 CI gate with two-worker contention, shared-store conformance, fail-closed shared-host startup, scope isolation and audit-chain validation;
- keep the bundled JSONL `PersistentEventStore` explicitly single-process/reference-grade.

# Changelog

## [0.10.0] - 2026-10-05

### Complete embedded trigger management

- extend the runtime-neutral embedded tool surface from source discovery/create to owner-scoped `trigger_list`, `trigger_inspect`, `trigger_pause`, `trigger_resume`, `trigger_delete` and `trigger_update`;
- keep every durable mutation behind the host-owned `control()` contract instead of embedding approval, policy or runtime semantics in Event Intelligence;
- add compact trigger summaries and deterministic filters for lifecycle status, trigger/version, connection, event, target, consumption mode and remaining firings;
- keep update immutable/versioned while preserving the original opaque continuation target;
- fail closed when a legacy host lacks the newer control contract for lifecycle mutations.

### Host conformance v2

- add an opt-in `management` conformance profile while keeping the default `core` profile for existing hosts;
- verify create → list → pause → no wake → resume → wake → update → new-condition behavior → delete → no wake;
- emit machine-readable `event-intelligence.host-conformance.v2` reports with the exercised profile;
- update the reference embedded host to pass the full management profile.


## [0.9.0] - 2026-10-05

### Runtime-neutral observability

- add the public `mcp-event-intelligence/observability` surface for structured operational `ei.*` events;
- cover lifecycle, MCP/event-source health, trigger mutations, matches, wake delivery, retry/dead-letter and scheduler failures;
- keep observability best-effort and non-blocking so slow or failing telemetry sinks cannot change Event Intelligence execution semantics;
- defensively exclude event payloads, evidence, continuation instructions and credential-like metadata from operational events;
- keep audit and observability separate: the audit chain remains durable and tamper-evident while observability stays host-owned and ephemeral.

### Host conformance

- add the public `mcp-event-intelligence/conformance` runner with a six-method runtime-neutral host adapter contract;
- emit machine-readable `event-intelligence.host-conformance.v1` reports;
- verify threshold/one-shot behavior, replay deduplication on persistent triggers, restart durability, bounded `maxFirings`, required observability and payload non-leakage;
- add a real embedded reference host and `npm run conformance:host`;
- document the integration contract without introducing Muffin, Artemis, OpenAI, Anthropic or logger-vendor adapters into EI core.


## [0.8.2] - 2026-10-05

### Embedded integration

- add deterministic namespaced activation receipts without ambiguous component encoding;
- allow static host-owned event connection iterables directly, snapshotting one-shot iterators safely;
- add normalized event-source diagnostics including registry attach failures and raw refresh outcomes;
- add generic tool/lifecycle binding for embedded runtime integrations;
- add host-owned error projection with canonical EI fallback semantics;
- document the reusable runtime-neutral host glue and keep named-runtime adapters out of EI core.

### Fixed

- prevent one-shot event iterables from disappearing on the second registry refresh;
- preserve failed source attachment information in diagnostics instead of reporting a clean empty setup;
- prevent receipt namespace/wake-id tuple collisions.

## [0.8.1] - 2026-10-05

### Fixed

- preserve successful durable trigger creation when host result projection fails after commit, falling back to the canonical inline success payload instead of reporting `EVENT_TRIGGER_CREATE_FAILED`;
- preserve the legacy `authorize()` callback's normalized error-result behavior while keeping native interrupt/suspension passthrough on the new `control()` contract;
- add regression coverage for both post-commit projection failure and legacy authorization callback rejection;
- align the root package-lock metadata with the published package version.

## [0.8.0] - 2026-10-05

### Embedded runtime integration

- add `createEmbeddedRuntimeIntegration()` above the lower-level host kit;
- add a runtime-neutral `EventSourceRegistry` over host-owned event connections;
- add portable EI capability metadata and a neutral tool catalog for host-owned exposure;
- add host-owned result projection with optional runtime result references;
- replace boolean authorization in the new integration surface with a host control contract that can execute or return an opaque deny/approval/interrupt/defer result;
- preserve native host interrupt/suspension exceptions instead of normalizing them into EI errors;
- keep tooling optional so headless/workflow runtimes can embed EI without exposing agent tools;
- document and test the invariant that EI core contains no named-runtime dispatch or per-runtime adapter matrix.

## [0.7.1] - 2026-10-04

### Fixed

- serialize and coalesce concurrent host MCP registry refreshes so an embedded runtime cannot observe a half-attached Events connection while `events/list` is still in flight;
- add a regression test for the subscribe + explicit-refresh race found while integrating Artemis.

## [0.7.0] - 2026-10-04

Embedded-host integration release.

### Runtime-neutral embedded host kit

- add `mcp-event-intelligence/embedded` as the high-level in-process integration surface;
- add `createEmbeddedEventIntelligence()` to compose host-owned MCP connections, lifecycle, activation delivery and optional portable agent tools;
- add `createActivationDispatcher()` for runtime-neutral target resolution, host-side receipt/idempotency checks and activation delivery;
- add `createEventIntelligenceAgentTools()` with portable tool descriptors independent of OpenAI, Anthropic, MCP tool objects, Muffin, Artemis or any other runtime;
- make continuation target `kind` host-defined rather than constrained to Event Intelligence's historical task vocabulary;
- expose runtime-neutral `EventActivation`, `EventEvidence` and `ContinuationTarget` type aliases.

### Host ownership boundaries

- Event Intelligence remains embedded: it does not become a separate MCP server or own agent-runtime credentials;
- MCP transports, OAuth/API credentials and connection lifecycle remain host-owned;
- authorization, tenant policy and continuation semantics remain host-owned;
- EI persists and evaluates future conditions, then returns the opaque continuation target and activation evidence to the host.

### Packaging and verification

- build `dist/` during git-based installs through `prepare`, so pinned GitHub revisions are usable by embedded hosts;
- add generic host-kit tests with a third-party runtime-shaped target to guard against Muffin/Artemis coupling;
- validate the packed npm surface including the new `./embedded` export.

## [0.6.1] - 2026-09-30

Patch release for post-merge v0.6 review findings.

### Fixed

- migrate the advertised store conformance fixture to the v0.2 Pattern trigger schema;
- create a valid Pattern match before exercising wake-claim exclusion in store conformance;
- bind temporal match `completedAt` to the reached deadline for that candidate's signature instead of the latest deadline reached by the whole Pattern buffer;
- add regression coverage for multiple temporal candidates becoming due in one scheduler tick;
- harden release automation against npm registry propagation delay.

## [0.6.0] - 2026-09-30

Breaking architecture cleanup: Pattern AST is now the single trigger model.

### Single canonical execution model

- remove the pre-Pattern `expression + temporal + correlation` trigger representation;
- remove `semanticCorrelation` and route semantic reasoning exclusively through explicit Pattern `semantic` nodes;
- remove the legacy compiler and the parallel legacy execution path;
- remove the direct single-event `EventProcessor`/semantic-condition wake path;
- make persisted triggers `clauses + pattern + lifecycle/effect`;
- make `TriggerPlanInput.pattern` the only advanced authoring surface, with simple plans deterministically compiling to Pattern automatically;
- expose Pattern directly through activation and inspection surfaces.

### Protocol and runtime

- bump internal Event Intelligence protocol/schema to `0.2.0` / `ei.v0.2`;
- bump composite trigger schema to `trigger.v0.2`;
- Activation Envelope v2 carries canonical Pattern and partition state;
- rename match correlation state to partition state where it represents Pattern partition identity;
- keep Pattern wire grammar `version: "2"` as a schema version, not a second runtime architecture.

### Production hardening

- add reproducible Pattern conformance and benchmark evidence;
- define explicit shared-store capabilities and fail closed when a backend cannot guarantee required distributed semantics;
- add durable semantic-decision caching tied to evaluator identity, trigger revision and immutable candidate-event identity;
- make authoritative runtime/store reads Promise-compatible for real database adapters;
- align embedded host, MCP control-plane and inspector surfaces with async authoritative reads;
- keep the bundled JSONL store explicitly single-process and reference-grade.

### Documentation and release surface

- rewrite README, Quickstart, Architecture and Protocol around the single Pattern runtime;
- remove current documentation claims of legacy trigger compatibility;
- align CLI, npm package metadata and MCP Registry metadata on v0.6.0.

### Breaking change

Persisted pre-v0.6 trigger definitions are intentionally not accepted by the v0.6 runtime. Historical release notes remain unchanged as history; runtime compatibility code does not.

## [0.5.0] - 2026-09-30

### Pattern AST v2 / advanced CEP

- add additive recursive Pattern AST v2 while keeping legacy composite triggers executable;
- add nested `allOf` / `anyOf` / `sequence`, explicit `next` / `followedBy` / `followedByAny` contiguity, repeat/optional quantifiers and greedy/lazy matching;
- add bounded negative patterns (`notNext`, `notFollowedBy`) and first-class calendar/absence/debounce/rate/distinct temporal nodes;
- add within/sliding/tumbling/hopping/session/count windows;
- add cross-event arithmetic comparisons plus startsWith/endsWith/regex/notIn/between/isNull/type predicates;
- add sum/avg/min/max/count/countDistinct/first/last/nth/stddev/percentile aggregates and derived-event measures;
- add changed/changedFrom/increasedBy/decreasedBy/delta/percentChange/stableFor/crossesAbove/crossesBelow state operators;
- add partitioned durable CEP buffers, overlap/after-match selection policies, bounded candidate budgets and bounded event-time retention;
- add vendor-neutral first-class `semantic` nodes behind `SemanticEvaluator`; TypeSafe Jev remains optional and explicit;
- enforce per-node semantic timeout, trigger-level semantic-evaluation budgets and audit every semantic decision, including rejects;
- validate Pattern v2 refs, partition dimensions, durations, payload paths and derived measures against live source contracts;
- add `compileLegacyTriggerToPatternV2()` for compatibility/migration and differential verification;
- expose the complete v2 language through `describeTriggerLanguage()` / `trigger_language_describe`;
- add end-to-end coverage for advanced predicates, quantifiers, contiguity, windows, arithmetic, state, semantic evaluation, partition isolation, negative deadlines and derived measures.

### Event-time correctness

- preserve host `receivedAt` separately from provider `occurredAt` through correlation evidence, derived lineage and activation hydration;
- sequence and window evaluation no longer depend on delivery order;
- partial matches are selected by compatible event-time span and can be re-anchored when an earlier event arrives late;
- add explicit `eventTime.allowedLatenessMs` watermarks for bounded late-event tolerance;
- events older than the watermark may finish retained compatible partials but cannot seed stale windows;
- late events outside `withinMs` are isolated instead of creating false composite matches.

### Agent authoring language

- add a versioned, self-describing trigger operator registry;
- add embedded `host.describeTriggerLanguage()` / scoped discovery;
- add non-mutating MCP `trigger_language_describe` with category/operator filtering;
- make the MCP `trigger_plan` tool reuse the package's canonical `TriggerPlanInputSchema` instead of maintaining a duplicate input schema;
- expose all canonical temporal operators through `TriggerPlanInput.temporal`;
- validate temporal event references and `distinct.path` against live source schemas before compilation;
- add registry/schema parity tests so supported operators cannot silently drift out of the agent-visible catalog.

### Trigger composition

- add explicit `conditionOnly: true` programs with no runtime target, continuation or derived output;
- agent-friendly planning can compile condition-only programs;
- identical active `(connection, event, arguments)` clauses share one upstream MCP EventSubscription with observable local fan-out count.

### MCP Events compatibility

- external draft assumptions are centralized behind a versioned compatibility profile instead of being spread through the runtime;
- the current default profile remains the 2026-09-25 experimental extension snapshot;
- host-owned/embedded integration remains the primary architecture; standalone/provider-native paths are compatibility surfaces, not a new deployment requirement.


### Compatibility

- Pattern AST v2 is additive; legacy composite/temporal triggers remain executable unchanged;
- the internal persisted Event Intelligence protocol/schema identifiers remain on the v0.1 compatibility line;
- `compileLegacyTriggerToPatternV2()` is available for migration/differential verification without forcing existing persisted triggers to rewrite;
- MCP Events remains experimental and isolated behind the versioned compatibility profile.


## [0.4.0] - 2026-09-25

Current MCP Events draft alignment.

### MCP Events boundary

- switched event capability negotiation to `capabilities.extensions["io.modelcontextprotocol/events"]`;
- removed the legacy `server/discover` / `io.modelcontextprotocol.experimental/events` compatibility surface;
- added paginated `events/list`, draft error semantics, nullable cursors and `_meta` preservation;
- validates subscription `arguments` against advertised `inputSchema`;
- separates EventSource descriptors from durable EventSubscriptions keyed by connection + event name + canonical arguments;
- stores independent cursor/delivery state per subscription;
- poll scheduling now follows server `nextPollMs` and keeps `hasMore` distinct from `truncated`;
- host-owned push and webhook adapters feed the same EventOccurrence pipeline as poll;
- added current-draft discovery/poll conformance-shaped regression coverage.

### Compatibility

- trigger clauses gain additive `arguments: {}`; existing persisted trigger definitions remain readable because omitted arguments default to an empty object;
- composite, temporal, derived-event and wake semantics are unchanged;
- event ingress targets the 2026-09-25 experimental draft direction represented by experimental-ext-triggers-events PR #7 and conformance PR #521, not a finalized MCP specification.

All notable public changes are documented here.

## [0.3.1] - 2026-09-20

Public-polish and reliability patch before wider distribution.

### Reliability

- fixed the lease-claim test cleanup race that could surface intermittent `ENOTEMPTY` errors while an in-flight worker was still writing;
- added repeated direct lease-claim contention coverage and full coordinator contention stress coverage.

### Documentation and public surface

- refreshed Security Policy and Security Model for scoped multi-tenant hosts, Activation Envelopes and the v0.3 agent-friendly planning flow;
- clarified the distinction between package version 0.3.x and the intentionally compatible internal protocol/schema v0.1 identifiers;
- refreshed Architecture and Protocol docs for `planTrigger()`, continuation contracts and wake hydration;
- updated MCP Registry docs to reflect the package and Registry as live, not deferred;
- updated the CLI help banner;
- removed the obsolete one-shot v0.1.0 release workflow.

## [0.3.0] - 2026-09-20

Agent-integration release focused on making Event Intelligence usable as a plug-and-play future-condition primitive.

### Agent-friendly trigger planning

- added deterministic `TriggerPlanInput` contracts;
- added `host.planTrigger()` / scoped `planTrigger()`;
- planner resolves live event sources and server IDs;
- planner validates predicate paths against advertised payload schemas;
- planner compiles `all`, `any`, `sequence` and `count` into the canonical trigger DSL;
- added numeric predicates `gt`, `gte`, `lt` and `lte`.

### Continuations and activation

- trigger definitions may now persist a first-class `continuation` contract;
- continuation instructions are separated from the condition that wakes the runtime;
- added Activation Envelope contracts;
- added `host.hydrateWake(wakeId)` / scoped `hydrateWake(wakeId)`;
- hydrated evidence can include matched event payloads according to the trigger context policy;
- activation evidence is explicitly labeled as untrusted external signal data;
- the wire wake remains reference-only by default.

### Embedded host ergonomics

- embedded wake callbacks may now receive `(packet, activation)`;
- existing one-argument callbacks remain compatible;
- trigger inspection now includes the persisted continuation contract.

### MCP control plane

- added non-mutating `trigger_plan`;
- added non-mutating `wake_hydrate`;
- `trigger_create` now accepts either a raw canonical definition or an agent-friendly plan;
- plan-based creation still uses the same confirmation, source-scope, owner and version checks.

### Verification

- end-to-end coverage verifies plan -> canonical trigger -> numeric predicate match -> reference-only wake -> hydrated activation -> runtime receipt;
- context-policy coverage verifies refs-only activation evidence;
- clean-room smoke now installs the candidate packed artifact rather than an old hard-coded npm version.

### Compatibility

Persisted protocol and trigger schema version identifiers remain at the v0.1 compatibility line. The new continuation field is optional, so existing stored triggers remain readable. Existing wake packets remain reference-only and unchanged on the wire.

## [0.2.1] - 2026-09-20

Patch hardening for shutdown determinism and multi-tenant verification.

### Fixed

- host shutdown now drains in-flight MCP polling, temporal/wake schedulers and persistent JSONL writes before returning;
- prevents background writes from racing temporary-directory cleanup and causing intermittent `ENOTEMPTY` failures;
- scoped isolation regression coverage now includes event source discovery, MCP client state/cursors, occurrences, audit records and wake visibility.

### Clarified

- the exported ERPNext helper is a typed MCP Events provider factory, not a credential-owning ERP connector;
- the production authenticated ERPNext implementation remains in `world-capability-mcp`, where real data access, tenant/company filtering, pagination, cursors and timezone handling are implemented.

## [0.2.0] - 2026-09-20

Production-hardening release for shared Event Intelligence hosts.

### Shared-host isolation

- explicit `scopeId` partitions for tenant/workspace isolation;
- scoped host views via `host.scope(scopeId)`;
- isolated triggers, matches, event sources, cursors, deadlines, derived events and wake delivery state;
- persistent scope restoration after restart;
- root host documented as a trusted operator/control-plane capability.

### Pluggable persistence

- `createEventIntelligenceHost({ store })` now accepts an external storage backend;
- `PersistentEventStore` remains the zero-dependency default;
- scoped custom backends can implement `forScope(scopeId)`;
- storage contract validates the operations required by Event Intelligence at startup.

### Durable wake delivery

- persisted wake-delivery state with `pending`, `claimed`, `retry_pending`, `delivered` and `dead_letter`;
- atomic claim/lease API for concurrent workers;
- bounded exponential retry and retry scheduler;
- restart recovery without a new provider event;
- reconciliation of a persisted runtime receipt after a crash without redelivering the wake;
- the direct `EventProcessor` path now uses the same durable retry semantics.

### Polling and load control

- single-flight polling per MCP connection;
- bounded `hasMore` page draining;
- cursor persistence after every drained page;
- explicit batch-limit reporting.

### Internal modularity

- composite store contracts extracted from `engine.ts`;
- matching/correlation helpers extracted into a dedicated module;
- derived-event cycle validation extracted into a graph module;
- lifecycle, deadline and audit support extracted from the engine.

### Provider coverage

- new `mcp-event-intelligence/provider/erpnext` export;
- provider-native ERPNext adapter for `erpnext.sales_invoice.submitted` and `erpnext.sales_order.created`;
- schema-validation and provider-generalization regression coverage.

### Verification

- tenant-isolation tests with identical trigger IDs in separate scopes;
- custom-store injection and restart persistence tests;
- polling single-flight and bounded-batching tests;
- retry, dead-letter, lease-contention and post-receipt crash-reconciliation tests;
- ERPNext provider adapter tests;
- CI, Security Scan, MCP Launch Check, Clean-room Smoke and Public Release Check green before release.

## [0.1.1] - 2026-09-20

Provider integration patch.

### Provider-facing MCP Events adapter

- public `mcp-event-intelligence/provider` package export;
- callback-backed `createMcpEventsProvider()` for stateless provider runtimes;
- generic experimental Events capability advertisement plus `server/discover`, `events/list`, and `events/poll` dispatch;
- provider-owned opaque cursors, authentication context, data queries and domain event semantics;
- fail-closed EventOccurrence and payload-schema validation;
- lower-level store-backed `ExperimentalMcpEventsServer` remains available through the provider export;
- packed-artifact smoke coverage for the new subpath.

The Event Intelligence and composite-trigger protocol/schema versions remain `0.1.0` / `v0.1`; this patch adds a package integration surface without changing persisted protocol contracts.

## [0.1.0] - 2026-09-20

Initial public reference release.

### Standard MCP control plane

- official TypeScript SDK v2 stdio server targeting MCP 2026-07-28;
- read-only Event Intelligence tools exposed by default;
- persistent mutation tools require explicit operator opt-in and confirmation IDs;
- `server.json` + npm `mcpName` ownership metadata;
- official MCP Registry schema/semantic validation in CI;
- packed npm artifact smoke-tested for MCP entrypoints.

### Launch visuals

- rendered hero architecture SVG;
- rendered durable-time/restart SVG;
- rendered Inspector/provenance SVG.

### Event ingestion and MCP Events boundary

- experimental MCP Events discovery, `events/list`, and `events/poll` compatibility;
- embedded host API discovers already-connected MCP clients from the harness registry;
- no duplicate provider URL/token configuration or per-MCP Event Intelligence setup;
- tools-only MCPs are ignored while Events-capable MCPs are attached automatically;
- dynamic registry refresh plus low-level attach/detach support;
- persistent opaque cursors and restart-safe event deduplication;
- GitHub provider webhook mapping into MCP EventOccurrence and automatic composite fan-in.

### Durable trigger engine

- `allOf`, `anyOf`, `sequence`, and `count`;
- deterministic same-value correlation;
- optional semantic correlation;
- persistent partial/matched/fired/expired state and replay safety;
- agent-authored trigger control with source scoping, advertised-field validation and approval gating;
- no bundled OpenAI planner: the surrounding agent authors the structured trigger directly.

### Temporal reasoning

- calendar-aware conditions with IANA timezones;
- `absence`, `not`, `unless`, `after`, `until`, `debounce`, `threshold`, `rate`, and `distinct`;
- durable deadlines that progress without a new provider event;
- restart recovery and DST-aware tests.

### Runtime continuations

- signed refs-only wake packets;
- one in-process harness wake dispatcher can route continuations to multiple agents;
- optional signed callback targets for standalone deployments;
- runtime receipts, retry/dead-letter lifecycle, and idempotency;
- trigger lifecycle policies: one-shot, max firings, cooldown, expiry, lease, update, delete, and self-retirement.

### Derived events and contracts

- trigger composition through immutable derived events;
- flattened root provenance and direct-parent lineage;
- cycle detection and recursion depth limits;
- versioned derived-event contracts with canonical schema fingerprints;
- compatibility preflight and ambiguous-consumer rejection.

### Observability and verification

- deterministic Trigger Inspector with why-fired / why-not-fired state;
- isolated trigger simulation;
- full-system black-box acceptance covering signed wake, contract evolution, replay, and restart during a pending deadline;
- real GitHub provider regression verified in the persistent environment.

### Known limitations

- MCP Events support targets an experimental design and is not a finalized MCP specification;
- automatic MCP discovery requires the embedding harness to expose its connected-client registry through the small host adapter interface;
- JSONL persistence is single-writer and reference-grade;
- no multi-replica / HA storage backend is included;
- the v0.1 MCP control plane is stdio-only; a Streamable HTTP control-plane transport is not included;
- Stateful Facts / current-state materialization is intentionally deferred.