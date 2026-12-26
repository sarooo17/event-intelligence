# Portable host recovery boundary

**Scope:** legacy persisted EI `0.11.0` JSONL, **offline only**.
This is a **host-neutral SDK interface**, not an official MCP standard, lossless migration,
a runtime-specific adapter or a permission to resume old watches.

## Supported offline public API

Published stable `1.1.0` exports `mcp-event-intelligence/host/recovery`.
Published `1.0.0` and `1.1.0-next.0` do not. Retired unpublished
`1.1.0-next.1` described the same offline export and was not published.
The export is three offline operations:

| Call | What the host gets | What stays false |
| --- | --- | --- |
| `diagnoseUnsupportedLegacyStartup` | `ABORT_AND_KEEP_OLD_RUNTIME` when a newer binary must not open the old directory | resume, automation shutdown, marker rewrite, migration |
| `inspectLegacyJsonlStore` | read-only counts and a snapshot digest; status stays `blocked` | provenance, quiescence, permission to cut over |
| `stageLegacyWatchesPaused` | a new directory of reauthorized paused watches after an explicit snapshot-bound reset approval | `safeToResumeOrDeploy`, imported receipts, cursors, deadlines, pattern history |

Diagnosis is read-only: `startupAttempted` is always `false`. `expectedV1StartupError` is a conservative prediction when inventory establishes any unmarked persisted JSONL row, including cursor, occurrence, event-source, derived-contract, lease or audit history. It is not an observed boot failure. A null prediction does not imply compatibility. A host must abort on refusal or any thrown error; retaining the original runtime/store does not override its existing safety policy.

Host duties when startup is refused:

1. Keep the installed `0.11.0` binary and the original store in service.
2. Do not point the newer process at that directory and do not write `pattern-v2-signature-contract.json` over it.
3. Do not treat the refusal as a reason to turn automation off or to resume a watch.
4. Take a verified backup of the whole Home. Inventory the copy. A paused recreation is a separate host approval into a different directory, and it is lossy.
5. Do not deploy or resume the paused directory. Provider completeness and post-effect reconciliation remain host-owned and are not certified here.

```js
import {
  diagnoseUnsupportedLegacyStartup,
  inspectLegacyJsonlStore,
  stageLegacyWatchesPaused,
} from 'mcp-event-intelligence/host/recovery';

const disposition = await diagnoseUnsupportedLegacyStartup({
  dataDir: '/quiesced/old-home',
  declaredVersion: '0.11.0',
});
// disposition.action === 'ABORT_AND_KEEP_OLD_RUNTIME'
// disposition.safeToResumeOrDeploy === false
```

Returning an owner from `authorizeWatch` records the host's decision. It does not prove an external identity system was checked. A denied reset, an unknown declared version, a drifted snapshot, or an unsafe receipt leaves the old directory unchanged.

## Draft v1.2.0 additive recovery contract

Published `1.1.0` and prepared `1.1.1` keep the four-symbol
`./host/recovery` surface above. Unreleased draft
[1.2.0 compatibility](releases/1.2.0-compatibility.md) adds the following
host-facing recovery contract. It is **not** on current `main` until Slices
S1–S4 land, and it does not authorize resume or deployment.
`safeToResumeOrDeploy` stays `false`.

- Inventory gains additive per-`wakeId` history counts
  `deliveryHistoryRows`, `distinctWakeIds`, `distinctDeliveredReceipts` and
  `conflictingDeliveredReceipts`. Last-write-wins counts stay. Two different
  delivered receipts, or a changed runtime/match/trigger identity on the
  same `wakeId`, add `CONFLICTING_DELIVERED_RECEIPTS`.
  `stageLegacyWatchesPaused` refuses that conflict before host authorization
  and writes nothing.
- Interrupted paused staging writes `.ei-legacy-staging-owner.json` after
  exclusive `mkdir`. `inspectLegacyStagingCandidate` classifies a target as
  `absent`, `incomplete-owned`, `complete-owned` or `foreign` without
  mutating it. `discardIncompleteLegacyStagingCandidate` removes only an
  incomplete-owned candidate whose marker matches the expected snapshot.
- The intended packed bridge import is `mcp-event-intelligence/host/bridge`.
  Unpublished Slice S3 draft currently proposes
  `mcp-event-intelligence/host/recovery/bridge`. Either path stays
  unavailable until the installed package actually exports it. See
  [`docs/examples/packed-legacy-recovery-bridge-consumer.mjs`](examples/packed-legacy-recovery-bridge-consumer.mjs).
- Packaged CLI `mcp-event-intelligence recovery` is intended to offer
  `preflight`, `receipts`, `diagnose`, `candidate inspect` and
  `candidate discard --yes`. Read-only inventory commands exit `2`.
  Inspect succeeds with `0`. Discard requires `--yes`.
- Muffin host operators using `muffin ei-legacy` reconcile each archived
  delivered receipt against the durable Turn ledger, inspect leftover
  staging candidates before retry, and discard only incomplete-owned
  leftovers. They keep the 0.11 runtime when startup is refused.

Experimental crypto ([#481](https://github.com/sarooo17/event-intelligence/issues/481),
[#453](https://github.com/sarooo17/event-intelligence/issues/453)) is
excluded. Optional certifications
[#376](https://github.com/sarooo17/event-intelligence/issues/376) and
[#317](https://github.com/sarooo17/event-intelligence/issues/317) remain
optional.

## Repository-local experimental bridge

The replay fence, poll-gap journal and effect ledger remain in
`scripts/legacy-recovery-host.mjs`. They are **not** part of
`mcp-event-intelligence/host/recovery` on published `1.1.0` or prepared
`1.1.1`. Draft 1.2.0 intends to publish the same five functions from
`mcp-event-intelligence/host/bridge` while keeping
`safeToResumeOrDeploy: false`. They do not change the
normal `mcp-event-intelligence/embedded` core, require Muffin, or contain a
special-case branch for any particular agent runtime.

## Stable design boundary

| EI recovery layer validates | Hosting runtime implements |
| --- | --- |
| Old archived receipt and event identity, source fingerprint, strict replay filtering | Durable host effect ledger; independently stable receipt IDs |
| Source cursor continuity checks and event payload collision/gap refusal | Actual MCP transport/client, provider-side replay attestation and source guarantees |
| Durable poll/write-ahead intent and checkpoint requirement | Strong exclusive worker fencing/lease and lifecycle authorization |
| Generic receipt/checkpoint proof shape and scoped tenant binding | Readback of **its own** persistent job/turn/checkpoint progress, with exact tenant/authority |
| Strict refusal on missing evidence | Backup/rollback, owner consent, and continuation dispatch |

EI neither knows nor opens any specific runtime database. A job scheduler might
store receipts in a JSONL queue; a graph orchestrator might use a workflow
checkpoint database; an agent host might use a SQLite TurnStore. Each exposes
the same **portable capabilities** through callbacks.

## Contract: four host-owned capabilities

The experimental bridge below is a **repository-local module for development/testing only**.
It is **not** the `mcp-event-intelligence/host/recovery` export and it is **not**
an available published npm subpath in `1.1.0`, `1.0.0` or `1.1.0-next.0`:

```js
import {
  createLegacyRecoveryHostBridge,
  openLegacyHostGapJournal,
  prepareLegacyHostRecovery,
} from '../scripts/legacy-recovery-host.mjs';

const host = createLegacyRecoveryHostBridge({
  runtimeId: 'my-agent-runtime',
  tenantId: 'my-tenant',
  authority: {
    // MUST be backed by a real host lease/fencing mechanism.
    assertExclusive: async (binding) => hostRuntime.assertRecoveryLease(binding),
  },
  receipts: {
    // MUST read independent, durable, host-issued receipt storage.
    lookup: async (request) => hostRuntime.readDurableWakeReceipt(request),
  },
  source: {
    // MUST have provider evidence, not fabricated stable-ID booleans.
    attestContinuity: async (evidence) => provider.verifyReplayFrontier(evidence),
  },
  checkpoints: {
    // MUST read the actually persisted new EI source cursor AND its writer epoch.
    readDurable: async (request) => hostRuntime.readPersistedMcpCheckpoint(request),
  },
});

// An operator must stop/fence ALL old writers, back up and isolate the
// original Home, and explicitly bind a verified source snapshot. Create
// the host-owned journal ONCE, outside the old v0.11 EI source directory.
const binding = {
  expectedSourceSnapshotSha256: '<64-lowercase-hex-SHA256>',
  sourceIdentitySha256: '<64-lowercase-hex-source-ID-digest>',
};
const epoch = await host.assertExclusive(binding);
const journal = await openLegacyHostGapJournal({
  directory: '<isolated-host-owned-directory>',
  mode: 'create',
  sourceSnapshotSha256: binding.expectedSourceSnapshotSha256,
  sourceIdentitySha256: binding.sourceIdentitySha256,
  tenantId: 'my-tenant',
  authorityEpoch: epoch,
});
const rehearsal = await prepareLegacyHostRecovery({
  host, journal, sourceDir: '<quiesced-legacy-store>',
  ...binding,
});
// rehearsal.safeToResumeOrDeploy === false: do NOT attach a live candidate.
```

The import path above is illustrative of local repository testing; adapt it
relative to your test location. A package-level export would require a
new release with an updated public npm export manifest. The placeholders
above are **not** ready-to-use runtime methods. A host adapter
must map them to its actual authorization and persistence APIs, verify
receipt principal `system:automation`, and return the exact typed shapes in
`scripts/legacy-recovery-host.d.mts`. EI does not make those methods up.

A generic `rehearsal.wrapConnection(connection)` rejects stale host epochs
before and after provider poll requests. Every old archived receipt must
match an actual independently readable host effect; every source frontier
declaration must be bound to the correct source digest, opaque cursor,
subscription identity and tenant. A cold restart must reopen the SAME
host-owned journal with `mode: 'open'`, not manufacture a new ready record.

After a synthetic poll the journal requires checkpoint confirmation. The
host must read its **committed** source progress, then use
`rehearsal.acknowledgePersistedCheckpoint({connectionId,eventName,cursor})`.
A process crash before acknowledgment preserves a blocked recovery state;
the checkpoint proof cannot be generated from EI's memory-only response.
The host must read the epoch recorded alongside committed progress, not echo
its current lease or the requested epoch. A missing or foreign epoch does not
satisfy the barrier, even if the source, scope and cursor are identical.

## Host compatibility tests

`test/v011-portable-host-recovery.test.mjs` runs the same contract and
replay isolation scenario against two unrelated **synthetic** host shapes:

- `queue-runner` — job IDs with file-backed queue receipt entries
- `workflow-orchestrator` — keyed workflow checkpoint records

Both read host-owned receipts independently, check a durable host source
checkpoint, and verify old/new event filtering. Both test a stolen
authority epoch: the old connection cannot poll, and a new process
cannot reuse the original journal under a different epoch.

The existing compiled-Muffin 0.11→v1 test remains **one additional consumer
fixture**, not the implementation template. **No runtime-specific naming,
database schema, continuation model, or callback is imported into EI core.**

## Local process contention and host authority

The recovery journal serializes each read/validate/replace transition across
independent processes on a local filesystem with atomic exclusive file
creation. If a process dies while holding the transition lock, a cold open
and further transitions refuse. There is no automatic timeout, takeover or
lock removal. An unexpected storage error may also leave this lock in place;
keep the original archive and require explicit operator disposition. Only
one authorized recovery writer is supported: this is not a distributed lock,
nor permission for an unrelated worker to adopt a running poll.

The existing host authority callback is independently exercised against
two actual PostgreSQL sessions in CI using a host-owned advisory lock.
The non-owner must be denied, and revoking ownership during an in-flight
poll must prevent the response from being returned to EI; a new epoch
cannot adopt the old journal. The PostgreSQL implementation exists in
the test only; hosts choose their own authority store and fencing policy.
The real-process tests also race two Node workers on the same local
journal and kill a worker holding its checkpoint transition lock.

## Operator recovery and rollback decision

Use this as an offline rehearsal checklist, not a production cutover runbook.
The host owns the backup mechanism, durable receipt store, source access,
operator approval and the deployment switch. EI must not copy a live host
database or decide when to resume an agent.

1. Fence all old and new writers. Establish the source SDK version from
   installed dependencies; preserve the exact old executable/dependency lock.
2. Take a complete quiesced host backup (not just EI JSONL), including the
   durable host receipt store. Verify an inventory and byte digests against
   the stopped source. Seal it under restricted host access. Refuse on a
   mismatch, partial copy, unknown version or any unexplained file.
3. Rehearse rollback **before** granting a new runtime permission to perform
   effects: restore to a different offline directory, reopen with the exact
   old SDK, verify ownership, old receipt IDs and old source cursor. Only
   allow original replay after checking the source can still serve it.
   Keep the sealed backup unchanged.
4. Create another isolated host copy with a **new** EI directory.
   Invoke the read-only preflight. The host must verify a separate durable
   operator reset approval through `authorizeReset(request)`: exact old
   source version, snapshot digest and reset-and-recreate-paused mode,
   approval identifier, acknowledged historical loss and downtime, verified
   complete backup. This is separate from individual watch reauthorization.
   No lossless conversion is supported. Stage reauthorized watches paused.
   The candidate intentionally loses Pattern history, terminal deadline history,
   old EI match/receipt records and cursor; never label it lossless.
   Missing reset approval, unresolved deadlines, denied ownership,
   in-flight or unaccounted-for receipts, changed
   snapshot, unknown source completeness, or a partial journal mean stop.
5. Independently reconcile the old receipts in the actual host ledger, prove
   provider replay completeness and exact source binding, then prepare
   the recovery fence and journal. Inspect the candidate as the authorized
   owner, verify scope isolation, and test original replay plus a new
   occurrence on a disposable copy. Read back committed host receipts and
   source checkpoint, cold restart, and verify no extra wake. This is a
   rehearsal only; neither the manifest nor a successful test authorizes
   a live activation.
6. If rehearsal fails, retain the sealed backup and original runtime. A
   pre-effect rollback may restore a verified **copy** of the old Home,
   with old source continuity and explicit host approval. **After any
   new effect may have been accepted, do not restore old cursors/receipts
   blindly.** Stop/fence both versions; reconcile all effects, including
   uncertain and pending ones, with the host and provider before any
   operator-approved recovery. Restoring filesystem bytes cannot undo
   external effects. Never auto-delete the candidate or original backup.

The compiled consumer test is intended to exercise a verified whole-Home
copy, pre-cutover rollback, and durable old/new SQLite Turn receipts after
a v1 restart, using a controlled source. A Turn receipt proves durable
enqueue, not execution of external tools or delivery of a user-visible
message. The general host contract remains unchanged.

## Explicit offline reset ledger

`sealLegacyOfflineResetContract()` is the supported **option B** record:
an operator-authorized, lossy reset and paused recreation. It requires the
rehearsal above, a snapshot-bound approval (`reset-and-recreate-paused`,
historical loss, downtime, host-verified backup, owner and authority epoch),
and a separate host directory. The ledger durably records every reconciled
historical receipt and the archived event-id frontier.

- A historical archived event id is a replay. Dispatch refuses it, and
  reusing a historical receipt or wake id is refused. A new occurrence may
  match more than one watch: the idempotency key is the scoped wake
  (`eventId`, `triggerId`, `triggerVersion`), not the event id alone.
- `dispatchScopedEffect` is the host receipt boundary. It requires
  `hostEffectContract: 'idempotent-durable-receipt'`. The host lookup
  returns explicit `absent`, `durable`, or `unknown`; null/undefined is
  ambiguous, never evidence of absence. The frozen lookup/effect request
  binds runtime, tenant, scope, owner, authority epoch and both source
  digests to the wake identity. A durable lookup must return those fields
  from the committed host receipt, not echo the current request. Missing
  or foreign bindings are conflicts. EI writes `pending` before calling
  the host effect, confirms only after a later lookup reads that same
  scoped durable receipt, and marks `unknown` for ambiguity or conflict.
  Unknown stays fail-closed. Live exclusive authority is checked again
  before the effect and before confirmation.
- This is not exactly-once for an arbitrary side effect. The host must
  make its receipt durable before any external work, and that receipt
  write must be idempotent. The ledger records
  `IDEMPOTENT_HOST_RECEIPT_NOT_ARBITRARY_SIDE_EFFECT`.
- A crash after `pending` and before the host receipt can dispatch once
  on restart. A crash after the durable receipt and before EI confirmation
  reconciles from lookup and does not perform again. A crash after
  confirmation does not perform again.
- The ledger directory is resolved with `realpath` before any file is
  created. A destination that is the old archive, a path inside it, a
  parent that contains it, or a symlink to any of those is refused.
- Before any pending, confirmed, or unknown row, `rollbackPreEffect`
  records a pre-effect rollback. The old archive is not modified.
- After any of those rows, rollback throws `POST_EFFECT_ROLLBACK_REFUSED`.
  Restoring old bytes cannot undo a host receipt.
- Mismatched runtime, tenant, owner, epoch, source snapshot or source
  identity is refused. A held transition lock or an interrupted replace
  stays fail-closed across reopen.

Provider evidence is a separate field. `synthetic-host-declared` records
`INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE`. A host-supplied
`independently-observed` binding is stored only when its cursor and digest
match this frontier, and is still labeled
`HOST_SUPPLIED_OBSERVATION_NOT_INDEPENDENT_CERTIFICATION`.
`assertIndependentProviderCertification()` always refuses. The archived
event-id set is not a provider completeness proof. `safeToResumeOrDeploy`
stays `false`. This ledger does not activate watches or write the old Home.

## Fault-matrix and explicit deadline disposition

The preflight now inventories the latest legacy deadline state by
`deadlineId`, checks the published 0.11 deadline row identity and due time,
and reports `pendingDeadlines` plus
`PENDING_DEADLINE_RECONCILIATION_REQUIRED`. Pending deadlines block both
paused reconstruction and replay preparation **before** authorization or
provider callbacks. An operator must settle them using the original host
and exact old SDK; do not edit the sealed backup or synthesize a terminal
status in the migration tool. Terminal deadline history stays archived
and is not imported into the newly created v1 watch. This does not infer
negative-event finality or prove preservation of historical candidates.

Quarantine supports separate scope directories and owner reauthorization,
but does not permit changing an existing watch's tenant binding, or using
an actor from another tenant. The replay fence still refuses multiscope
state: this is not a multiscope cutover. Wrong or already-v1 signature
markers, unknown source versions, malformed JSONL and ambiguous deadline
identity fail without creating a candidate. Existing destinations are
never overwritten. A failed or interrupted rehearsal does not authorize
any watch activation; retain the original backup.

## Recovery disposition matrix (experimental contract)

The following dispositions describe the bounded offline rehearsal, not a
public migration API. A lossless migration would preserve all watch semantics,
pending candidates, temporal history, source progress, and effect identities
across the version transition. No such conversion is implemented. The only
supported public reconstruction is explicitly lossy and paused. Preserve the
original archive and old executable independently of every candidate.

| Legacy state or evidence | Required disposition | Owner of missing proof |
| --- | --- | --- |
| Authorized watch definition and scope | Recreate paused in a separate directory after snapshot-bound reset and watch approvals; refuse tenant reassignment. | Host authorization |
| Pattern candidate/match/negative-event history and terminal deadlines | Archive, do not import or infer absence/finality. Record acknowledged historical loss in the reset decision. | Operator and host |
| Pending deadline, claimed/pending receipt, ambiguous old row | Stop before staging/replay; reconcile using the old host and SDK, then take and approve a fresh snapshot. Never edit the sealed archive. | Host and operator |
| Delivered historical receipt | Verify independently persisted host receipt against archived identity and automation principal; missing/conflicting proof blocks replay preparation. Keep original host ledger. | Host receipt store |
| Old source cursor and archived event IDs | Archive cursor, prove source identity and continuity independently; first replay uses exact legacy cursor, subsequent replay uses exact acknowledged durable cursor. Archived IDs alone cannot prove completeness. | Provider and host |
| Unknown continuity, truncation, collision, stale epoch or wrong checkpoint | Refuse progress; retain journal and archive. Do not invent a cursor, skip a gap or recreate a ready journal. | Provider and host authority/checkpoint stores |
| New wake with explicit durable absence and pending intent | Allow only idempotent host receipt creation under live authority in isolated rehearsal; check committed scoped receipt before confirmation. | Host atomic effect boundary |
| Existing durable scoped receipt | Reconcile without dispatch; receipt bindings must come from persisted data, not from the request. | Host receipt store |
| Ambiguous/conflicting lookup or confirmed receipt later absent | Mark unknown and refuse; never redispatch or silently restore old state. Preserve ledger for operator reconciliation. | Host and operator |
| No new receipt intent ever recorded | Pre-effect rollback may be recorded with matching approval. Restore only a verified offline copy; separately prove old source continuity. | Host and operator |
| Any pending, unknown or confirmed intent | Refuse pre-effect rollback even if a callback failed. Fence writers and reconcile possible effects before any separately authorized disposition. | Host and operator |

The host must enforce the exclusive epoch at its actual durable receipt and
checkpoint commit boundaries. A callback returning an apparently valid proof
does not make it true. An explicit absence must come from the authoritative
ledger in the same scope; a timeout, null or stale replica is not absence.
The recovery ledger does not erase ambiguous history or decide compensation.
There is no automatic transition to a live state.

### Evidence mapping

The reference implementation at the audit base
`30299a5b6a5cd9798af5ca810a5a826871a99f7b` has the following regression suites.
This mapping identifies test coverage, not new independent certification.

- `test/v011-portable-host-recovery.test.mjs`: two synthetic host shapes,
  missing capabilities/receipts, stale attestations, initial cursor skip,
  restart cursor substitution, persisted epoch mismatch, real local HTTP/SQLite
  replay and truncation, and host PostgreSQL session fencing.
- `test/v011-offline-reset-reconciliation.test.mjs`: historical replay
  suppression, new scoped wake, missing/foreign receipt bindings, ambiguous
  lookup, actual process death around durable receipt writes, cold reopen,
  lost authority, pre-effect rollback and post-intent refusal.
- Public API staging/refusal tests establish archive immutability and paused
  reconstruction only; the separate compiled consumer fixture is additional
  reference-host evidence, not the template or a real independent provider.

Acceptance 7 of #426 still requires an independently operated source and
host-owned durable effect ledger; acceptance 8 requires separate review and
release qualification if the public contract changes.
`safeToResumeOrDeploy:false` and `independentProviderCertified:false`
remain invariant.

## Important limitations

- This does **not** expand legacy recovery beyond single default-scope,
  single polling MCP source with explicit old archive for replay, **nor** imply that
  EI v1 itself lacks multi-tenant, multi-source or PostgreSQL capabilities.
- The local journal uses file+directory `fsync` and exclusive transitions,
  but remains a **single-authorized-writer** recovery profile. Do not use
  it as distributed locking on arbitrary shared/network filesystems.
  A distributed deployment must enforce end-to-end authority/fencing,
  host-persisted revocation and crash-safe compensation independently,
  including at the actual effect and checkpoint commit boundaries.
- This does not bridge old Pattern candidate state or guarantee a fully
  lossless old Home migration. It is an explicit, narrow recovery option.
- Provider declaration callbacks are trust boundaries, not independent
  proof that any real MCP server retains a complete replay history.
- The reported state is always `safeToResumeOrDeploy:false`. The offline
  reset ledger reconciles idempotent host receipts and refuses post-effect
  rollback. It does not authorize production cutover, make arbitrary side
  effects exactly once, or certify an independent provider. Those #426
  gates remain open in [EI #426](https://github.com/sarooo17/event-intelligence/issues/426).

**Do not merge #962 or publish a new EI version solely because a host
conformance test succeeds.**
