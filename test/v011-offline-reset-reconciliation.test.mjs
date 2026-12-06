import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createLegacyRecoveryHostBridge,
  openLegacyHostGapJournal,
  prepareLegacyHostRecovery,
  sealLegacyOfflineResetContract,
} from '../scripts/legacy-recovery-host.mjs';
import { inspectLegacyJsonlStore } from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';

const code = expected => error => error?.code === expected;
const line = value => JSON.stringify(value) + '\n';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const historicEvent = {
  eventId: 'existing-event', name: 'fixture.changed',
  timestamp: '2026-10-05T09:00:00.000Z', data: { count: 17 },
};
const OWNER = 'watch-owner';
const EPOCH = 'exclusive-epoch-1';

function effectBinding(request) {
  return Object.fromEntries([
    'runtimeId', 'tenantId', 'scopeId', 'ownerPrincipalId', 'authorityEpoch',
    'sourceSnapshotSha256', 'sourceIdentitySha256',
  ].map(field => [field, request[field]]));
}

async function digestDirectory(dir) {
  const names = (await readdir(dir)).sort();
  const digest = createHash('sha256');
  for (const name of names) {
    digest.update(name);
    digest.update(await readFile(path.join(dir, name)));
  }
  return digest.digest('hex');
}

async function durableJson(file, value) {
  const text = JSON.stringify(value);
  const tmp = file + '.tmp';
  const handle = await open(tmp, 'w', 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally { await handle.close(); }
  await rename(tmp, file);
  const dir = await open(path.dirname(file), 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}

function queueContract(file, tenantId) {
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  return {
    runtimeId: 'queue-runner',
    async effects() {
      return (await read()).durableJobs.filter(job => job.generation === 'new');
    },
    async lookup(receiptId) {
      const job = (await read()).durableJobs.find(item => item.jobId === receiptId);
      return job && {
        receiptId: job.jobId, wakeId: job.wakeId, runtimeId: 'queue-runner',
        tenantId: job.tenant, scopeId: 'default', state: 'durable',
        principalKind: 'system', principalSource: job.origin,
      };
    },
    async lookupEffect(identity) {
      const job = (await read()).durableJobs.find(item => item.jobId === identity.receiptId);
      if (!job || job.generation !== 'new') return { outcome: 'absent' };
      return {
        ...job.recoveryBinding, tenantId: job.tenant,
        outcome: 'durable', state: 'durable', eventId: job.eventId,
        receiptId: job.jobId, wakeId: job.wakeId, triggerId: job.triggerId,
        triggerVersion: job.triggerVersion,
      };
    },
    async perform(identity) {
      const raw = await read();
      if (raw.durableJobs.some(job => job.jobId === identity.receiptId)) return;
      raw.durableJobs.push({
        jobId: identity.receiptId, wakeId: identity.wakeId, tenant: tenantId,
        recoveryBinding: effectBinding(identity),
        origin: 'automation', generation: 'new', eventId: identity.eventId,
        triggerId: identity.triggerId, triggerVersion: identity.triggerVersion,
      });
      await durableJson(file, raw);
    },
  };
}

function workflowContract(file, tenantId) {
  const read = async () => JSON.parse(await readFile(file, 'utf8'));
  return {
    runtimeId: 'workflow-orchestrator',
    async effects() {
      return Object.values((await read()).checkpoints)
        .filter(item => item.generation === 'new');
    },
    async lookup(receiptId) {
      const item = (await read()).checkpoints[receiptId];
      return item && {
        receiptId, wakeId: item.taskWake, runtimeId: 'workflow-orchestrator',
        tenantId: item.namespace, scopeId: 'default', state: 'durable',
        principalKind: item.principal.split(':')[0],
        principalSource: item.principal.split(':')[1],
      };
    },
    async lookupEffect(identity) {
      const item = (await read()).checkpoints[identity.receiptId];
      if (!item || item.generation !== 'new') return { outcome: 'absent' };
      return {
        ...item.recoveryBinding, tenantId: item.namespace,
        outcome: 'durable', state: 'durable', eventId: item.eventId,
        receiptId: identity.receiptId, wakeId: item.taskWake,
        triggerId: item.triggerId, triggerVersion: item.triggerVersion,
      };
    },
    async perform(identity) {
      const raw = await read();
      if (raw.checkpoints[identity.receiptId]) return;
      raw.checkpoints[identity.receiptId] = {
        taskWake: identity.wakeId, namespace: tenantId,
        recoveryBinding: effectBinding(identity),
        principal: 'system:automation', generation: 'new',
        eventId: identity.eventId, triggerId: identity.triggerId,
        triggerVersion: identity.triggerVersion,
      };
      await durableJson(file, raw);
    },
  };
}

async function scenario(kind, fn) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-offline-reset-'));
  const old = path.join(root, 'old-ei');
  const journalDir = path.join(root, 'journal');
  const resetDir = path.join(root, 'reset');
  await mkdir(old);
  await mkdir(journalDir);
  await mkdir(resetDir);
  const runtimeId = kind === 'queue' ? 'queue-runner' : 'workflow-orchestrator';
  const tenantId = kind === 'queue' ? 'tenant-q' : 'tenant-w';
  const receiptId = kind === 'queue' ? 'queue-job-id-26' : 'workflow-checkpoint-id-17';
  const ledgerFile = path.join(root, 'host-ledger.json');
  const adapter = kind === 'queue'
    ? queueContract(ledgerFile, tenantId)
    : workflowContract(ledgerFile, tenantId);
  await writeFile(ledgerFile, JSON.stringify(kind === 'queue'
    ? { durableJobs: [{ jobId: receiptId, wakeId: 'old-wake', tenant: tenantId, origin: 'automation', generation: 'historical' }] }
    : { checkpoints: { [receiptId]: { taskWake: 'old-wake', namespace: tenantId, principal: 'system:automation', generation: 'historical' } } }));
  await writeFile(path.join(old, 'triggers.jsonl'), line({
    triggerId: 'old-watch', version: '1', conditionOnly: true, withinMs: 60000,
    clauses: [{ id: 'a', serverId: 'fixture-server', event: 'fixture.changed', arguments: {}, where: [] }],
    pattern: { version: '2', root: { kind: 'event', ref: 'a' } },
  }));
  await writeFile(path.join(old, 'trigger-states.jsonl'), line({
    triggerId: 'old-watch', version: '1', status: 'active',
    owner: { type: 'owner', principal_id: OWNER, tenant_id: tenantId },
  }));
  await writeFile(path.join(old, 'wake-deliveries.jsonl'), line({
    wakeId: 'old-wake', matchId: 'old-match', triggerId: 'old-watch',
    triggerVersion: '1', runtime: runtimeId, status: 'delivered',
    runtimeReceiptId: receiptId,
  }));
  await writeFile(path.join(old, 'mcp-client-states.jsonl'), line({
    connectionId: 'fixture-connection', serverId: 'fixture-server',
    eventName: 'fixture.changed', arguments: {}, subscriptionId: 'poll-sub',
    cursor: 'old-cursor', deliveryMode: 'poll',
  }));
  await writeFile(path.join(old, 'mcp-events.jsonl'), line({
    sequence: 1, serverId: 'fixture-server', subscriptionId: 'poll-sub',
    event: historicEvent,
  }));
  const inspected = await inspectLegacyJsonlStore(old, { declaredVersion: '0.11.0' });
  const bind = {
    expectedSourceSnapshotSha256: inspected.sourceSnapshotSha256,
    sourceIdentitySha256: hash([historicEvent.eventId]),
  };
  const bridge = createLegacyRecoveryHostBridge({
    runtimeId, tenantId,
    authority: {
      async assertExclusive(input) {
        return {
          exclusive: true, epoch: EPOCH, runtimeId: input.runtimeId,
          tenantId: input.tenantId, scopeId: input.scopeId,
          sourceSnapshotSha256: input.sourceSnapshotSha256,
          sourceIdentitySha256: input.sourceIdentitySha256,
        };
      },
    },
    receipts: { lookup: request => adapter.lookup(request.receiptId) },
    source: {
      async attestContinuity(evidence) {
        return {
          ...evidence, stableEventIds: true, immutableEventIdMapping: true,
          cursorPortableToTargetVersion: true,
          completeReplayThroughLegacyCursor: true, noUnreportedGaps: true,
          supportsPolling: true,
        };
      },
    },
    checkpoints: { async readDurable() { return null; } },
  });
  const rehearsalFor = async mode => {
    const journal = await openLegacyHostGapJournal({
      directory: journalDir, mode, tenantId,
      sourceSnapshotSha256: bind.expectedSourceSnapshotSha256,
      sourceIdentitySha256: bind.sourceIdentitySha256,
      authorityEpoch: EPOCH,
    });
    return prepareLegacyHostRecovery({
      host: bridge, journal, sourceDir: old, ...bind,
    });
  };
  try {
    await fn({
      root, old, resetDir, adapter, bind, rehearsalFor, runtimeId, tenantId,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function approvalOf(rehearsal) {
  return {
    mode: 'reset-and-recreate-paused',
    sourceVersion: '0.11.0',
    sourceSnapshotSha256: rehearsal.sourceSnapshotSha256,
    sourceIdentitySha256: rehearsal.sourceIdentitySha256,
    ownerPrincipalId: OWNER,
    authorityEpoch: rehearsal.authorityEpoch,
    approvalId: 'reset-approval-1',
    acceptsHistoricalLoss: true,
    acceptsDowntime: true,
    backupVerifiedByHost: true,
  };
}

function actorOf(rehearsal, extra = {}) {
  return {
    runtimeId: rehearsal.runtimeId,
    tenantId: rehearsal.tenantId,
    ownerPrincipalId: OWNER,
    authorityEpoch: rehearsal.authorityEpoch,
    sourceSnapshotSha256: rehearsal.sourceSnapshotSha256,
    sourceIdentitySha256: rehearsal.sourceIdentitySha256,
    ...extra,
  };
}

function authorityProof(rehearsal, extra = {}) {
  return {
    exclusive: true,
    authorityEpoch: rehearsal.authorityEpoch,
    runtimeId: rehearsal.runtimeId,
    tenantId: rehearsal.tenantId,
    ownerPrincipalId: OWNER,
    sourceSnapshotSha256: rehearsal.sourceSnapshotSha256,
    sourceIdentitySha256: rehearsal.sourceIdentitySha256,
    scopeId: 'default',
    ...extra,
  };
}

function dispatchInput(rehearsal, adapter, wake, overrides = {}) {
  return actorOf(rehearsal, {
    hostEffectContract: 'idempotent-durable-receipt',
    assertLiveAuthority: async () => authorityProof(rehearsal),
    lookupHostReceipt: identity => adapter.lookupEffect(identity),
    performHostEffect: identity => adapter.perform(identity),
    ...wake,
    ...overrides,
  });
}

async function seal(rehearsal, resetDir, mode = 'create', evidence = { class: 'synthetic-host-declared' }) {
  return sealLegacyOfflineResetContract({
    rehearsal, directory: resetDir, mode, ownerPrincipalId: OWNER,
    approval: mode === 'create' ? approvalOf(rehearsal) : undefined,
    evidence: mode === 'create' ? evidence : undefined,
  });
}

for (const kind of ['queue', 'workflow']) {
  test(`${kind} reset ledger admits one new wake, suppresses historical replay, and refuses post-effect rollback`, async () => {
    await scenario(kind, async ({ old, resetDir, adapter, rehearsalFor }) => {
      const archive = await digestDirectory(old);
      const rehearsal = await rehearsalFor('create');
      assert.equal(rehearsal.independentProviderCertified, false);
      assert.equal(rehearsal.providerEvidenceLimitation, 'INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE');
      const contract = await seal(rehearsal, resetDir);
      assert.equal(contract.safeToResumeOrDeploy, false);
      const historical = await contract.observeHistoricalReplay(actorOf(rehearsal, {
        eventId: historicEvent.eventId,
      }));
      assert.equal(historical.additionalHostEffects, 0);
      assert.equal((await adapter.effects()).length, 0);
      const historicalWake = {
        eventId: historicEvent.eventId, receiptId: 'should-not-exist',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      };
      await assert.rejects(contract.dispatchScopedEffect(
        dispatchInput(rehearsal, adapter, historicalWake)),
        code('HISTORICAL_REPLAY_EFFECT_REFUSED'));
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, {
        eventId: 'genuine-new-event', receiptId: kind === 'queue' ? 'queue-job-id-26' : 'workflow-checkpoint-id-17',
        wakeId: 'fresh-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('HISTORICAL_RECEIPT_REUSE_REFUSED'));
      assert.equal((await adapter.effects()).length, 0);

      const wake = {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      };
      const otherWatch = {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-2',
        wakeId: 'second-watch-wake', triggerId: 'second-watch', triggerVersion: '1',
      };
      const admitted = await contract.dispatchScopedEffect(
        dispatchInput(rehearsal, adapter, wake));
      assert.equal(admitted.outcome, 'confirmed');
      assert.equal(admitted.performed, true);
      assert.equal(admitted.additionalHostEffects, 1);
      assert.equal(admitted.arbitrarySideEffectsExactlyOnce, false);
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, {
        eventId: 'another-occurrence', receiptId: 'different-receipt',
        wakeId: 'new-wake', triggerId: 'other-watch', triggerVersion: '1',
      })), code('NEW_WAKE_RECEIPT_CONFLICT'));
      assert.equal((await adapter.effects()).length, 1);
      const secondWatch = await contract.dispatchScopedEffect(
        dispatchInput(rehearsal, adapter, otherWatch));
      assert.equal(secondWatch.additionalHostEffects, 1);
      assert.equal((await adapter.effects()).length, 2);
      const duplicate = await contract.dispatchScopedEffect(
        dispatchInput(rehearsal, adapter, wake));
      assert.equal(duplicate.performed, false);
      assert.equal(duplicate.additionalHostEffects, 0);
      assert.equal((await adapter.effects()).length, 2);
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, {
        ...wake, receiptId: 'conflicting-receipt', wakeId: 'conflicting-wake',
      })), code('NEW_WAKE_RECEIPT_CONFLICT'));
      assert.equal((await adapter.effects()).length, 2);

      const cold = await seal(await rehearsalFor('open'), resetDir, 'open');
      const replay = await cold.observeHistoricalReplay(actorOf(rehearsal, {
        eventId: historicEvent.eventId,
      }));
      assert.equal(replay.additionalHostEffects, 0);
      const again = await cold.dispatchScopedEffect(dispatchInput(rehearsal, adapter, wake));
      assert.equal(again.performed, false);
      assert.equal(again.additionalHostEffects, 0);
      const otherAgain = await cold.dispatchScopedEffect(
        dispatchInput(rehearsal, adapter, otherWatch));
      assert.equal(otherAgain.additionalHostEffects, 0);
      assert.equal((await adapter.effects()).length, 2);
      const beforeRollback = await digestDirectory(resetDir);
      await assert.rejects(cold.rollbackPreEffect(actorOf(rehearsal, {
        approvalId: 'reset-approval-1',
      })), code('POST_EFFECT_ROLLBACK_REFUSED'));
      assert.equal(await digestDirectory(resetDir), beforeRollback);
      assert.equal((await cold.status()).newReceiptCount, 2);
      assert.equal((await cold.status()).newReceipts.every(row => row.outcome === 'confirmed'), true);
      assert.equal((await cold.status()).disposition, 'open');
      assert.equal((await cold.status()).independentProviderCertified, false);
      assert.ok((await cold.status()).limitations.includes('INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE'));
      assert.throws(() => cold.assertIndependentProviderCertification(),
        code('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED'));
      assert.equal(await digestDirectory(old), archive);
      assert.equal((await readdir(old)).includes('pattern-v2-signature-contract.json'), false);
    });
  });

  test(`${kind} pre-effect rollback preserves the archive and refuses a later wake`, async () => {
    await scenario(kind, async ({ old, resetDir, adapter, rehearsalFor }) => {
      const archive = await digestDirectory(old);
      const rehearsal = await rehearsalFor('create');
      const contract = await seal(rehearsal, resetDir);
      const rolled = await contract.rollbackPreEffect(actorOf(rehearsal, {
        approvalId: 'reset-approval-1',
      }));
      assert.equal(rolled.disposition, 'rolled-back-pre-effect');
      assert.equal(rolled.additionalHostEffects, 0);
      assert.equal((await adapter.effects()).length, 0);
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('RESET_ROLLED_BACK_BEFORE_EFFECT'));
      assert.equal((await adapter.effects()).length, 0);
      const cold = await seal(await rehearsalFor('open'), resetDir, 'open');
      assert.equal((await cold.status()).disposition, 'rolled-back-pre-effect');
      assert.equal(await digestDirectory(old), archive);
    });
  });

  test(`${kind} reset ledger refuses mismatched owner, epoch and source`, async () => {
    await scenario(kind, async ({ resetDir, rehearsalFor }) => {
      const rehearsal = await rehearsalFor('create');
      const contract = await seal(rehearsal, resetDir);
      await assert.rejects(contract.dispatchScopedEffect(actorOf(rehearsal, {
        ownerPrincipalId: 'other-owner',
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('RESET_RECONCILIATION_OWNER_MISMATCH'));
      await assert.rejects(contract.dispatchScopedEffect(actorOf(rehearsal, {
        authorityEpoch: 'exclusive-epoch-2',
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('RESET_RECONCILIATION_EPOCH_MISMATCH'));
      await assert.rejects(contract.observeHistoricalReplay(actorOf(rehearsal, {
        sourceSnapshotSha256: 'ab'.repeat(32),
        eventId: historicEvent.eventId,
      })), code('RESET_RECONCILIATION_SOURCE_MISMATCH'));
      assert.equal((await contract.status()).newReceiptCount, 0);
      await assert.rejects(sealLegacyOfflineResetContract({
        rehearsal: { ...rehearsal, authorityEpoch: 'exclusive-epoch-2' },
        directory: resetDir, mode: 'open', ownerPrincipalId: OWNER,
      }), code('RESET_RECONCILIATION_BINDING_MISMATCH'));
      await assert.rejects(sealLegacyOfflineResetContract({
        rehearsal, directory: resetDir, mode: 'open',
        ownerPrincipalId: 'other-owner',
      }), code('RESET_RECONCILIATION_BINDING_MISMATCH'));
      await assert.rejects(sealLegacyOfflineResetContract({
        rehearsal: {
          ...rehearsal,
          sourceIdentitySha256: 'cd'.repeat(32),
        },
        directory: resetDir, mode: 'open', ownerPrincipalId: OWNER,
      }), code('RESET_RECONCILIATION_BINDING_MISMATCH'));
    });
  });
}

test('synthetic certification flag and incomplete independent observation fail closed before a ledger exists', async () => {
  await scenario('queue', async ({ resetDir, rehearsalFor }) => {
    const rehearsal = await rehearsalFor('create');
    await assert.rejects(seal(rehearsal, resetDir, 'create', {
      class: 'synthetic-host-declared', independentProviderCertified: true,
    }), code('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED'));
    await assert.rejects(seal(rehearsal, resetDir, 'create', {
      class: 'independently-observed', observationId: 'obs-1',
      observedLegacyCursor: 'old-cursor', observationDigest: 'c'.repeat(64),
    }), code('INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE'));
    await assert.rejects(seal(rehearsal, resetDir, 'create', {
      class: 'unspecified',
    }), code('PROVIDER_EVIDENCE_CLASS_REQUIRED'));
    assert.deepEqual(await readdir(resetDir), []);
    const contract = await seal(rehearsal, resetDir);
    assert.equal((await contract.status()).evidenceClass, 'synthetic-host-declared');
    assert.throws(() => contract.assertIndependentProviderCertification(),
      code('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED'));
  });
});

function crashChildSource(moduleUrl) {
  return `
    import { open, readFile, rename } from 'node:fs/promises';
    import path from 'node:path';
    import { openLegacyOfflineResetContract } from ${JSON.stringify(moduleUrl)};
    const binding = JSON.parse(process.env.EI_RESET_BINDING);
    const wake = JSON.parse(process.env.EI_RESET_WAKE);
    const file = process.env.EI_LEDGER_FILE;
    const kind = process.env.EI_HOST_KIND;
    const effectBinding = request => Object.fromEntries([
      'runtimeId', 'tenantId', 'scopeId', 'ownerPrincipalId', 'authorityEpoch',
      'sourceSnapshotSha256', 'sourceIdentitySha256',
    ].map(field => [field, request[field]]));
    const phase = process.env.EI_CRASH_PHASE;
    const read = async () => JSON.parse(await readFile(file, 'utf8'));
    async function durableJson(value) {
      const tmp = file + '.tmp';
      const handle = await open(tmp, 'w', 0o600);
      try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
      finally { await handle.close(); }
      await rename(tmp, file);
      const dir = await open(path.dirname(file), 'r');
      try { await dir.sync(); } finally { await dir.close(); }
    }
    async function lookupHostReceipt(identity) {
      const raw = await read();
      const row = kind === 'queue'
        ? raw.durableJobs.find(job => job.jobId === identity.receiptId && job.generation === 'new')
        : raw.checkpoints[identity.receiptId];
      if (!row || (kind !== 'queue' && row.generation !== 'new')) return { outcome: 'absent' };
      return {
        ...row.recoveryBinding, tenantId: kind === 'queue' ? row.tenant : row.namespace,
        outcome: 'durable', state: 'durable',
        eventId: row.eventId,
        receiptId: identity.receiptId,
        wakeId: kind === 'queue' ? row.wakeId : row.taskWake,
        triggerId: row.triggerId, triggerVersion: row.triggerVersion,
      };
    }
    async function performHostEffect(identity) {
      if (phase === 'before-effect') process.kill(process.pid, 'SIGKILL');
      const raw = await read();
      if (kind === 'queue') {
        if (!raw.durableJobs.some(job => job.jobId === identity.receiptId)) {
          raw.durableJobs.push({
            jobId: identity.receiptId, wakeId: identity.wakeId, tenant: binding.tenantId,
            recoveryBinding: effectBinding(identity),
            origin: 'automation', generation: 'new', eventId: identity.eventId,
            triggerId: identity.triggerId, triggerVersion: identity.triggerVersion,
          });
        }
      } else if (!raw.checkpoints[identity.receiptId]) {
        raw.checkpoints[identity.receiptId] = {
          taskWake: identity.wakeId, namespace: binding.tenantId,
          recoveryBinding: effectBinding(identity),
          principal: 'system:automation', generation: 'new',
          eventId: identity.eventId, triggerId: identity.triggerId,
          triggerVersion: identity.triggerVersion,
        };
      }
      await durableJson(raw);
      if (phase === 'after-effect') process.kill(process.pid, 'SIGKILL');
    }
    const contract = await openLegacyOfflineResetContract({ ...binding, mode: 'open' });
    const result = await contract.dispatchScopedEffect({
      ...wake,
      hostEffectContract: 'idempotent-durable-receipt',
      assertLiveAuthority: async () => ({
        exclusive: true, authorityEpoch: binding.authorityEpoch,
        runtimeId: binding.runtimeId, tenantId: binding.tenantId,
        ownerPrincipalId: binding.ownerPrincipalId,
        sourceSnapshotSha256: binding.sourceSnapshotSha256,
        sourceIdentitySha256: binding.sourceIdentitySha256,
        scopeId: 'default',
      }),
      lookupHostReceipt, performHostEffect,
    });
    if (result.outcome !== 'confirmed' || result.additionalHostEffects !== 1) process.exit(2);
    if (phase === 'after-confirm') process.kill(process.pid, 'SIGKILL');
    process.exit(3);
  `;
}

for (const kind of ['queue', 'workflow']) {
  for (const phase of ['before-effect', 'after-effect', 'after-confirm']) {
    test(`${kind} OS crash ${phase} reconciles from the durable host receipt`, {
      skip: process.platform === 'win32' ? 'SIGKILL unavailable' : false,
    }, async () => {
      await scenario(kind, async ({ root, resetDir, adapter, rehearsalFor }) => {
        const rehearsal = await rehearsalFor('create');
        await seal(rehearsal, resetDir);
        const ledger = path.join(root, 'host-ledger.json');
        const moduleUrl = pathToFileURL(fileURLToPath(new URL(
          '../scripts/lib/v011-offline-reset-reconciliation.mjs', import.meta.url,
        ))).href;
        const wake = {
          eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
          wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
        };
        const binding = {
          directory: resetDir,
          runtimeId: rehearsal.runtimeId,
          tenantId: rehearsal.tenantId,
          ownerPrincipalId: OWNER,
          authorityEpoch: rehearsal.authorityEpoch,
          sourceSnapshotSha256: rehearsal.sourceSnapshotSha256,
          sourceIdentitySha256: rehearsal.sourceIdentitySha256,
          legacyCursor: rehearsal.legacyCursor,
          canonicalSourceDir: rehearsal.canonicalSourceDir,
        };
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', crashChildSource(moduleUrl)], {
          env: {
            ...process.env,
            EI_RESET_BINDING: JSON.stringify(binding),
            EI_RESET_WAKE: JSON.stringify({ ...actorOf(rehearsal), ...wake }),
            EI_LEDGER_FILE: ledger,
            EI_HOST_KIND: kind,
            EI_CRASH_PHASE: phase,
          },
          timeout: 15000,
          encoding: 'utf8',
        });
        assert.equal(result.signal, 'SIGKILL', result.stderr);
        const crashedEffects = (await adapter.effects()).length;
        const reopened = await seal(await rehearsalFor('open'), resetDir, 'open');
        const crashed = (await reopened.status()).newReceipts.find(row => row.wakeId === 'new-wake');
        if (phase === 'before-effect') {
          assert.equal(crashedEffects, 0);
          assert.equal(crashed.outcome, 'pending');
        } else if (phase === 'after-effect') {
          assert.equal(crashedEffects, 1);
          assert.equal(crashed.outcome, 'pending');
        } else {
          assert.equal(crashedEffects, 1);
          assert.equal(crashed.outcome, 'confirmed');
        }
        const reconciled = await reopened.dispatchScopedEffect(
          dispatchInput(rehearsal, adapter, wake));
        assert.equal(reconciled.outcome, 'confirmed');
        assert.equal((await adapter.effects()).length, 1);
        if (phase === 'before-effect') assert.equal(reconciled.performed, true);
        else assert.equal(reconciled.performed, false);
        const replay = await reopened.dispatchScopedEffect(
          dispatchInput(rehearsal, adapter, wake));
        assert.equal(replay.performed, false);
        assert.equal(replay.additionalHostEffects, 0);
        assert.equal((await adapter.effects()).length, 1);
        const lookedUp = await adapter.lookupEffect(wake);
        assert.equal(lookedUp.outcome, 'durable');
        assert.equal(lookedUp.wakeId, 'new-wake');
      });
    });
  }
}

for (const kind of ['queue', 'workflow']) {
  test(`${kind} ambiguous host lookup and lost authority do not perform`, async () => {
    await scenario(kind, async ({ resetDir, adapter, rehearsalFor }) => {
      const rehearsal = await rehearsalFor('create');
      const contract = await seal(rehearsal, resetDir);
      const wake = {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      };
      let performs = 0;
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, wake, {
        lookupHostReceipt: async () => ({ outcome: 'unknown' }),
        performHostEffect: async () => { performs += 1; },
      })), code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
      assert.equal(performs, 0);
      assert.equal((await adapter.effects()).length, 0);
      assert.equal((await contract.status()).newReceipts[0].outcome, 'unknown');
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, wake, {
        performHostEffect: async () => { performs += 1; },
      })), code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
      assert.equal(performs, 0);
      let authorityCalls = 0;
      const blocked = {
        eventId: 'another-new-event', receiptId: 'new-receipt-9',
        wakeId: 'blocked-wake', triggerId: 'old-watch', triggerVersion: '1',
      };
      await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, blocked, {
        assertLiveAuthority: async () => {
          authorityCalls += 1;
          if (authorityCalls >= 2) return { ...authorityProof(rehearsal), exclusive: false };
          return authorityProof(rehearsal);
        },
        performHostEffect: async identity => {
          performs += 1;
          await adapter.perform(identity);
        },
      })), code('RESET_RECONCILIATION_AUTHORITY_LOST'));
      assert.equal(performs, 0);
      assert.equal((await contract.status()).newReceipts.find(row => row.wakeId === 'blocked-wake').outcome, 'pending');
      const resumed = await contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, blocked));
      assert.equal(resumed.performed, true);
      assert.equal((await adapter.effects()).length, 1);
      assert.equal((await adapter.lookupEffect(blocked)).outcome, 'durable');
    });
  });
}

test('a matching host observation is recorded and still not treated as certification', async () => {
  await scenario('workflow', async ({ resetDir, rehearsalFor }) => {
    const rehearsal = await rehearsalFor('create');
    const contract = await seal(rehearsal, resetDir, 'create', {
      class: 'independently-observed',
      observationId: 'host-observation-1',
      observedLegacyCursor: rehearsal.legacyCursor,
      observationDigest: rehearsal.sourceIdentitySha256,
    });
    const status = await contract.status();
    assert.equal(status.evidenceClass, 'independently-observed');
    assert.equal(status.independentProviderCertified, false);
    assert.equal(status.safeToResumeOrDeploy, false);
    assert.ok(status.limitations.includes(
      'HOST_SUPPLIED_OBSERVATION_NOT_INDEPENDENT_CERTIFICATION'));
    assert.equal(status.limitations.includes('INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE'), false);
    assert.throws(() => contract.assertIndependentProviderCertification(),
      code('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED'));
  });
});

test('reset ledger refuses archive overlap, including symlinks and path aliases, before any write', async () => {
  await scenario('workflow', async ({ root, old, resetDir, rehearsalFor }) => {
    const rehearsal = await rehearsalFor('create');
    const before = await digestDirectory(old);
    await assert.rejects(seal(rehearsal, old), code('RESET_LEDGER_SOURCE_OVERLAP'));
    await assert.rejects(seal(rehearsal, root), code('RESET_LEDGER_SOURCE_OVERLAP'));
    const alias = path.join(root, 'archive-alias');
    await symlink(old, alias);
    await assert.rejects(seal(rehearsal, alias), code('RESET_LEDGER_SOURCE_OVERLAP'));
    const nested = path.join(old, 'nested-ledger');
    await mkdir(nested);
    await assert.rejects(seal(rehearsal, nested), code('RESET_LEDGER_SOURCE_OVERLAP'));
    await rm(nested, { recursive: true, force: true });
    await assert.rejects(seal(rehearsal, path.join(old, '..', path.basename(old))),
      code('RESET_LEDGER_SOURCE_OVERLAP'));
    assert.equal(await digestDirectory(old), before);
    const entries = await readdir(old);
    assert.equal(entries.includes('host-legacy-offline-reset-reconciliation.json'), false);
    assert.equal(entries.includes('host-legacy-offline-reset-reconciliation.json.transition-lock'), false);
    const outside = path.join(root, 'reset-alias');
    await symlink(resetDir, outside);
    const contract = await seal(rehearsal, outside);
    assert.equal(contract.safeToResumeOrDeploy, false);
    assert.equal((await readdir(resetDir)).includes('host-legacy-offline-reset-reconciliation.json'), true);
    assert.equal(await digestDirectory(old), before);
  });
});

test('interrupted reset replace and a forged certification bit fail closed', async () => {
  await scenario('queue', async ({ resetDir, rehearsalFor }) => {
    const rehearsal = await rehearsalFor('create');
    const contract = await seal(rehearsal, resetDir);
    const file = path.join(resetDir, 'host-legacy-offline-reset-reconciliation.json');
    const pending = path.join(resetDir, 'host-legacy-offline-reset-reconciliation.json.pending-test');
    await writeFile(pending, '{}\n');
    await assert.rejects(seal(await rehearsalFor('open'), resetDir, 'open'),
      code('RESET_RECONCILIATION_INTERRUPTED_WRITE'));
    await rm(pending);
    const record = JSON.parse(await readFile(file, 'utf8'));
    record.independentProviderCertified = true;
    await writeFile(file, JSON.stringify(record) + '\n');
    await assert.rejects(seal(await rehearsalFor('open'), resetDir, 'open'),
      code('RESET_RECONCILIATION_RECORD_TAMPERED'));
    assert.equal(contract.independentProviderCertified, false);
  });
});


for (const kind of ['queue', 'workflow']) {
  test(`${kind} reset effect refuses unbound or foreign durable receipts and ambiguous absence`, async () => {
    await scenario(kind, async ({ resetDir, adapter, rehearsalFor }) => {
      const rehearsal = await rehearsalFor('create');
      const contract = await seal(rehearsal, resetDir);
      const base = {eventId:'new-occurrence',receiptId:'new-receipt',
        wakeId:'new-wake',triggerId:'old-watch',triggerVersion:'1'};
      const current = {...actorOf(rehearsal),scopeId:'default'};
      const good = await contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, base, {
        performHostEffect: async request => {
          assert.equal(Object.isFrozen(request), true);
          assert.deepEqual(effectBinding(request), effectBinding(current));
          await adapter.perform(request);
        },
      }));
      assert.equal(good.additionalHostEffects,1);
      const persisted = await adapter.lookupEffect(base);
      assert.deepEqual(effectBinding(persisted),effectBinding(current));
      let calls = 0;
      const cases = [
        ['runtimeId','foreign-runtime'], ['tenantId','foreign-tenant'],
        ['scopeId','other'], ['ownerPrincipalId','foreign-owner'],
        ['authorityEpoch','stale-epoch'], ['sourceSnapshotSha256','a'.repeat(64)],
        ['sourceIdentitySha256','b'.repeat(64)], ['authorityEpoch',undefined],
      ];
      for (const [i,[field,value]] of cases.entries()) {
        const wake = {...base,eventId:'new-'+i,receiptId:'receipt-'+i,wakeId:'wake-'+i};
        await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal,adapter,wake,{
          lookupHostReceipt: async request => {
            assert.deepEqual(effectBinding(request),effectBinding(current));
            // An otherwise matching durable proof from the wrong namespace.
            return {...persisted,...wake,[field]:value};
          },
          performHostEffect: async () => { calls++; },
        })),code('NEW_WAKE_RECEIPT_CONFLICT'));
        assert.equal((await contract.status()).newReceipts.find(row=>row.wakeId===wake.wakeId).outcome,'unknown');
      }
      for (const [i,missing] of [null,undefined].entries()) {
        const wake={...base,eventId:'unknown-'+i,receiptId:'unknown-r-'+i,wakeId:'unknown-w-'+i};
        await assert.rejects(contract.dispatchScopedEffect(dispatchInput(rehearsal,adapter,wake,{
          lookupHostReceipt:async()=>missing,
          performHostEffect:async()=>{calls++;},
        })),code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
        assert.equal((await contract.status()).newReceipts.find(row=>row.wakeId===wake.wakeId).outcome,'unknown');
      }
      assert.equal(calls,0);
      assert.equal((await adapter.effects()).length,1);
      const cold=await seal(await rehearsalFor('open'),resetDir,'open');
      assert.equal((await cold.status()).newReceipts.filter(row=>row.outcome==='unknown').length,10);
      await assert.rejects(cold.dispatchScopedEffect(dispatchInput(rehearsal,adapter,{
        ...base,eventId:'unknown-0',receiptId:'unknown-r-0',wakeId:'unknown-w-0',
      })),code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
      assert.equal((await adapter.effects()).length,1);
      assert.equal(cold.safeToResumeOrDeploy,false);
    });
  });
}


for (const kind of ['queue', 'workflow']) {
  test(`${kind} confirmed receipt disappearing after cold reopen never authorizes redispatch`, async () => {
    await scenario(kind, async ({ old, resetDir, adapter, rehearsalFor }) => {
      const archive = await digestDirectory(old);
      const rehearsal = await rehearsalFor('create');
      const contract = await seal(rehearsal, resetDir);
      const wake = {
        eventId: 'new-occurrence', receiptId: 'new-receipt',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      };
      const first = await contract.dispatchScopedEffect(dispatchInput(rehearsal, adapter, wake));
      assert.equal(first.outcome, 'confirmed');
      assert.equal((await adapter.effects()).length, 1);
      const reopened = await rehearsalFor('open');
      const cold = await seal(reopened, resetDir, 'open');
      let calls = 0;
      // Model authoritative ledger loss or inconsistent read after restart;
      // even an explicit absent response cannot undo a confirmed EI intent.
      await assert.rejects(cold.dispatchScopedEffect(dispatchInput(reopened, adapter, wake, {
        lookupHostReceipt: async () => ({ outcome: 'absent' }),
        performHostEffect: async () => { calls += 1; },
      })), code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
      assert.equal((await cold.status()).newReceipts[0].outcome, 'unknown');
      const again = await seal(await rehearsalFor('open'), resetDir, 'open');
      await assert.rejects(again.dispatchScopedEffect(dispatchInput(reopened, adapter, wake, {
        performHostEffect: async () => { calls += 1; },
      })), code('RESET_EFFECT_OUTCOME_AMBIGUOUS'));
      assert.equal(calls, 0);
      assert.equal((await adapter.effects()).length, 1);
      assert.equal(await digestDirectory(old), archive);
      assert.equal(again.safeToResumeOrDeploy, false);
    });
  });
}
