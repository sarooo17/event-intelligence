import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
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

async function digestDirectory(dir) {
  const names = (await readdir(dir)).sort();
  const digest = createHash('sha256');
  for (const name of names) {
    digest.update(name);
    digest.update(await readFile(path.join(dir, name)));
  }
  return digest.digest('hex');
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
    async recordEffect(receipt) {
      const raw = await read();
      raw.durableJobs.push({
        jobId: receipt.receiptId, wakeId: receipt.wakeId, tenant: tenantId,
        origin: 'automation', generation: 'new',
      });
      await writeFile(file, JSON.stringify(raw));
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
    async recordEffect(receipt) {
      const raw = await read();
      raw.checkpoints[receipt.receiptId] = {
        taskWake: receipt.wakeId, namespace: tenantId,
        principal: 'system:automation', generation: 'new',
      };
      await writeFile(file, JSON.stringify(raw));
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
      await assert.rejects(contract.commitNewWake(actorOf(rehearsal, {
        eventId: historicEvent.eventId, receiptId: 'should-not-exist',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('HISTORICAL_REPLAY_EFFECT_REFUSED'));
      assert.equal((await adapter.effects()).length, 0);

      const admitted = await contract.commitNewWake(actorOf(rehearsal, {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      }));
      assert.equal(admitted.additionalHostEffects, 1);
      await adapter.recordEffect({ receiptId: 'new-receipt-1', wakeId: 'new-wake' });
      const duplicate = await contract.commitNewWake(actorOf(rehearsal, {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      }));
      assert.equal(duplicate.additionalHostEffects, 0);
      assert.equal(duplicate.duplicate, true);
      assert.equal((await adapter.effects()).length, 1);
      await assert.rejects(contract.commitNewWake(actorOf(rehearsal, {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-2',
        wakeId: 'other-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('NEW_WAKE_RECEIPT_CONFLICT'));
      assert.equal((await adapter.effects()).length, 1);

      const cold = await seal(await rehearsalFor('open'), resetDir, 'open');
      const replay = await cold.observeHistoricalReplay(actorOf(rehearsal, {
        eventId: historicEvent.eventId,
      }));
      assert.equal(replay.additionalHostEffects, 0);
      const again = await cold.commitNewWake(actorOf(rehearsal, {
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      }));
      assert.equal(again.additionalHostEffects, 0);
      assert.equal((await adapter.effects()).length, 1);
      const beforeRollback = await digestDirectory(resetDir);
      await assert.rejects(cold.rollbackPreEffect(actorOf(rehearsal, {
        approvalId: 'reset-approval-1',
      })), code('POST_EFFECT_ROLLBACK_REFUSED'));
      assert.equal(await digestDirectory(resetDir), beforeRollback);
      assert.equal((await cold.status()).newReceiptCount, 1);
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
      await assert.rejects(contract.commitNewWake(actorOf(rehearsal, {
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
      await assert.rejects(contract.commitNewWake(actorOf(rehearsal, {
        ownerPrincipalId: 'other-owner',
        eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
        wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
      })), code('RESET_RECONCILIATION_OWNER_MISMATCH'));
      await assert.rejects(contract.commitNewWake(actorOf(rehearsal, {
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

test('SIGKILL after a durable new-wake commit reopens exactly once', {
  skip: process.platform === 'win32' ? 'SIGKILL unavailable' : false,
}, async () => {
  await scenario('workflow', async ({ resetDir, adapter, rehearsalFor }) => {
    const rehearsal = await rehearsalFor('create');
    await seal(rehearsal, resetDir);
    const moduleUrl = pathToFileURL(fileURLToPath(new URL(
      '../scripts/lib/v011-offline-reset-reconciliation.mjs', import.meta.url,
    ))).href;
    const source = `
      import { openLegacyOfflineResetContract } from ${JSON.stringify(moduleUrl)};
      const binding = JSON.parse(process.env.EI_RESET_BINDING);
      const wake = JSON.parse(process.env.EI_RESET_WAKE);
      const contract = await openLegacyOfflineResetContract({ ...binding, mode: 'open' });
      const result = await contract.commitNewWake(wake);
      if (result.additionalHostEffects !== 1) process.exit(2);
      process.kill(process.pid, 'SIGKILL');
    `;
    const binding = {
      directory: resetDir,
      runtimeId: rehearsal.runtimeId,
      tenantId: rehearsal.tenantId,
      ownerPrincipalId: OWNER,
      authorityEpoch: rehearsal.authorityEpoch,
      sourceSnapshotSha256: rehearsal.sourceSnapshotSha256,
      sourceIdentitySha256: rehearsal.sourceIdentitySha256,
      legacyCursor: rehearsal.legacyCursor,
    };
    const wake = actorOf(rehearsal, {
      eventId: 'genuine-new-event', receiptId: 'new-receipt-1',
      wakeId: 'new-wake', triggerId: 'old-watch', triggerVersion: '1',
    });
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
      env: {
        ...process.env,
        EI_RESET_BINDING: JSON.stringify(binding),
        EI_RESET_WAKE: JSON.stringify(wake),
      },
      timeout: 15000,
      encoding: 'utf8',
    });
    assert.equal(result.signal, 'SIGKILL', result.stderr);
    assert.equal((await adapter.effects()).length, 0);
    const reopened = await seal(await rehearsalFor('open'), resetDir, 'open');
    const status = await reopened.status();
    assert.equal(status.newReceiptCount, 1);
    assert.equal(status.newReceipts[0].receiptId, 'new-receipt-1');
    const retry = await reopened.commitNewWake(wake);
    assert.equal(retry.additionalHostEffects, 0);
    await adapter.recordEffect({ receiptId: status.newReceipts[0].receiptId, wakeId: 'new-wake' });
    assert.equal((await adapter.effects()).length, 1);
    const third = await reopened.commitNewWake(wake);
    assert.equal(third.additionalHostEffects, 0);
    assert.equal((await adapter.effects()).length, 1);
  });
});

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
