#!/usr/bin/env node
// Clean-room consumer of a packed tarball. Imports only the public package.
// The published 0.11.0 store is prepared by the harness; this file does not
// import repository source or a runtime-specific adapter.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEventIntelligence } from 'mcp-event-intelligence/embedded';
import {
  diagnoseUnsupportedLegacyStartup,
  inspectLegacyJsonlStore,
  LegacyJsonlPreflightError,
  stageLegacyWatchesPaused,
} from 'mcp-event-intelligence/host/recovery';

const legacyDir = process.env.EI_LEGACY_STORE;
const workDir = process.env.EI_WORK_DIR;
const expectedVersion = process.env.EI_EXPECTED_PACKAGE_VERSION;
if (!legacyDir || !workDir || !expectedVersion) {
  throw new Error('Packed recovery consumer requires the prepared legacy store');
}

const installed = JSON.parse(await readFile(new URL(
  './node_modules/mcp-event-intelligence/package.json',
  import.meta.url,
), 'utf8'));
assert.equal(installed.name, 'mcp-event-intelligence');
assert.equal(installed.version, expectedVersion);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
await access(path.join(
  scriptDir, 'node_modules/mcp-event-intelligence/scripts/host-recovery.mjs',
));
await mkdir(workDir, { recursive: true });

async function fileInventory(dir) {
  const files = [];
  async function walk(root, relative = '') {
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(relative, entry.name);
      const full = path.join(root, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else if (entry.isFile()) {
        const bytes = await readFile(full);
        files.push({
          path: rel.replaceAll(path.sep, '/'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
      } else {
        throw new Error('Unexpected non-file in legacy store');
      }
    }
  }
  await walk(dir);
  return files;
}

function assertRefusal(error, code) {
  assert.equal(error instanceof LegacyJsonlPreflightError, true);
  assert.equal(error.code, code);
}

const queueOwner = {
  type: 'owner', principal_id: 'queue-runner-owner', tenant_id: 'fixture',
};
const workflowOwner = {
  type: 'owner', principal_id: 'workflow-subject', tenant_id: 'fixture',
};

function queueRunnerHost(snapshot) {
  const jobs = new Map([
    [snapshot, { kind: 'queue-job', jobId: 'job-reset-1' }],
    ['synthetic-legacy-watch', {
      kind: 'queue-job', principalId: queueOwner.principal_id, tenantId: 'fixture', workerId: 'queue-worker',
    }],
    ['synthetic-legacy-watch-b', {
      kind: 'queue-job', principalId: queueOwner.principal_id, tenantId: 'fixture', workerId: 'queue-worker',
    }],
  ]);
  return {
    authorizeReset: async request => {
      const job = jobs.get(request.sourceSnapshotSha256);
      if (!job || job.kind !== 'queue-job' || !job.jobId) return null;
      return {
        ...request,
        approvalId: job.jobId,
        acceptsHistoricalLoss: true,
        acceptsDowntime: true,
        backupVerifiedByHost: true,
      };
    },
    authorizeWatch: async ({ legacyOwner, definition }) => {
      const job = jobs.get(definition.triggerId);
      if (!job || job.kind !== 'queue-job' || job.tenantId !== legacyOwner?.tenant_id) return null;
      return {
        owner: { type: 'owner', principal_id: job.principalId, tenant_id: job.tenantId },
        actor: { type: 'agent', principal_id: job.workerId, tenant_id: job.tenantId },
      };
    },
  };
}

function workflowHost(snapshot) {
  const steps = [
    { kind: 'workflow-step', snapshot, workflowId: 'wf-reset-9', approved: true },
    {
      kind: 'workflow-step', triggerId: 'synthetic-legacy-watch',
      subjectId: workflowOwner.principal_id, tenantId: 'fixture', orchestratorId: 'workflow-engine',
    },
    {
      kind: 'workflow-step', triggerId: 'synthetic-legacy-watch-b',
      subjectId: workflowOwner.principal_id, tenantId: 'fixture', orchestratorId: 'workflow-engine',
    },
  ];
  return {
    authorizeReset: async request => {
      const step = steps.find(item =>
        item.kind === 'workflow-step' && item.snapshot === request.sourceSnapshotSha256 && item.approved);
      if (!step) return null;
      return {
        ...request,
        approvalId: step.workflowId,
        acceptsHistoricalLoss: true,
        acceptsDowntime: true,
        backupVerifiedByHost: true,
      };
    },
    authorizeWatch: async ({ legacyOwner, definition }) => {
      const step = steps.find(item => item.triggerId === definition.triggerId);
      if (!step || step.tenantId !== legacyOwner?.tenant_id) return null;
      return {
        owner: { type: 'owner', principal_id: step.subjectId, tenant_id: step.tenantId },
        actor: { type: 'service', principal_id: step.orchestratorId, tenant_id: step.tenantId },
      };
    },
  };
}

async function openOwned(dataDir, owner) {
  return createEventIntelligence({
    dataDir,
    env: {
      TYPESAFE_API_KEY: '',
      TEMPORAL_TICK_MS: '100000',
      WAKE_RETRY_TICK_MS: '100000',
    },
    mcp: { list: () => [] },
    runtime: {
      deliver: () => ({ runtimeReceiptId: 'packed-recovery-unused' }),
      receiptNamespace: 'packed-legacy-recovery',
      resolveContext: () => ({
        owner,
        actor: { type: 'agent', principal_id: 'packed-inspector', tenant_id: owner.tenant_id },
        target: { runtime: 'packed-consumer', kind: 'task', id: 'inspect' },
      }),
      control: () => ({ action: 'execute', execution: { receiptId: 'inspect-only' } }),
    },
  });
}

async function listOwned(dataDir, owner) {
  const integration = await openOwned(dataDir, owner);
  try {
    const tool = integration.toolCatalog.get('trigger_list');
    assert.ok(tool, 'packed embedded catalog is missing trigger_list');
    const result = await tool.execute({}, {});
    assert.equal(result.ok, true, JSON.stringify(result.error));
    return result.data.triggers.map(row => ({
      triggerId: row.triggerId,
      version: row.version,
      status: row.status,
      connectionIds: row.connectionIds,
    })).sort((a, b) => a.triggerId.localeCompare(b.triggerId));
  } finally {
    await integration.close();
  }
}

const before = await fileInventory(legacyDir);
const disposition = await diagnoseUnsupportedLegacyStartup({
  dataDir: legacyDir,
  declaredVersion: '0.11.0',
});
assert.equal(disposition.disposition, 'abort-keep-old-runtime');
assert.equal(disposition.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
assert.equal(disposition.code, 'LEGACY_V011_STARTUP_UNSUPPORTED');
assert.equal(disposition.safeToResumeOrDeploy, false);
assert.equal(disposition.resumeAuthorized, false);
assert.equal(disposition.automationSilentlyDisabled, false);
assert.equal(disposition.migrationPerformed, false);
assert.equal(disposition.sourceMutatedByThisCall, false);
assert.equal(disposition.signatureMarkerRewriteAuthorized, false);
assert.equal(disposition.oldRuntimeAndStoreMustBeRetained, true);
assert.equal(disposition.resetIsLossless, false);
assert.equal(disposition.arbitrarySideEffectsExactlyOnce, false);
assert.equal(disposition.independentProviderCertified, false);
assert.equal(disposition.inventoryAuthorizesStartup, false);
assert.equal(disposition.pausedRecreationAuthorizesResume, false);
assert.equal(disposition.startupAttempted, false);
assert.equal(disposition.expectedV1StartupError, 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE');
assert.equal(disposition.inventory.scopes.length, 1);
assert.equal(disposition.inventory.scopes[0].counts.totalWatches, 2);
assert.equal(disposition.inventory.scopes[0].counts.deliveredReceipts, 1);
assert.equal(disposition.inventory.status, 'blocked');
assert.ok(disposition.hostResponsibilities.length >= 5);

const unknown = await diagnoseUnsupportedLegacyStartup({
  dataDir: legacyDir,
  declaredVersion: '9.9.9',
});
assert.equal(unknown.code, 'UNSUPPORTED_SOURCE_VERSION');
assert.equal(unknown.safeToResumeOrDeploy, false);
assert.equal(unknown.inventory, null);
const extra = await diagnoseUnsupportedLegacyStartup({
  dataDir: legacyDir,
  declaredVersion: '0.11.0',
  authorizeReset: () => null,
});
assert.equal(extra.code, 'UNSUPPORTED_RECOVERY_OPTION');
assert.equal(extra.migrationPerformed, false);

const inventory = await inspectLegacyJsonlStore(legacyDir, { declaredVersion: '0.11.0' });
assert.equal(inventory.sourceSnapshotSha256, disposition.sourceSnapshotSha256);
assert.equal(inventory.migrationPerformed, false);
assert.equal(inventory.sourceReadOnly, true);
const snapshot = inventory.sourceSnapshotSha256;

async function refuses(target, code, options) {
  await assert.rejects(
    stageLegacyWatchesPaused({
      sourceDir: legacyDir,
      targetDir: path.join(workDir, target),
      expectedSourceSnapshotSha256: options.snapshot ?? snapshot,
      declaredVersion: '0.11.0',
      authorizeReset: options.authorizeReset,
      authorizeWatch: options.authorizeWatch,
    }),
    error => {
      assertRefusal(error, code);
      return true;
    },
  );
  await assert.rejects(access(path.join(workDir, target)));
}

await refuses('denied-reset', 'EXPLICIT_RESET_DECISION_REQUIRED', {
  authorizeReset: async () => null,
  authorizeWatch: async () => {
    throw new Error('watch authorization must not run after a denied reset');
  },
});
await refuses('denied-watch', 'HOST_REAUTHORIZATION_DENIED', {
  authorizeReset: async request => ({
    ...request,
    approvalId: 'denied-watch-approval',
    acceptsHistoricalLoss: true,
    acceptsDowntime: true,
    backupVerifiedByHost: true,
  }),
  authorizeWatch: async () => null,
});
await refuses('foreign-tenant', 'HOST_REAUTHORIZATION_TENANT_MISMATCH', {
  authorizeReset: async request => ({
    ...request,
    approvalId: 'foreign-tenant-approval',
    acceptsHistoricalLoss: true,
    acceptsDowntime: true,
    backupVerifiedByHost: true,
  }),
  authorizeWatch: async () => ({
    owner: { type: 'owner', principal_id: 'other-owner', tenant_id: 'other-tenant' },
    actor: { type: 'agent', principal_id: 'other-actor', tenant_id: 'other-tenant' },
  }),
});
await refuses('wrong-snapshot', 'SOURCE_SNAPSHOT_CHANGED', {
  snapshot: 'ab'.repeat(32),
  authorizeReset: async () => {
    throw new Error('authorization must not run for a drifted snapshot');
  },
  authorizeWatch: async () => null,
});

assert.deepEqual(await fileInventory(legacyDir), before);

const queue = queueRunnerHost(snapshot);
const queueManifest = await stageLegacyWatchesPaused({
  sourceDir: legacyDir,
  targetDir: path.join(workDir, 'queue-candidate'),
  expectedSourceSnapshotSha256: snapshot,
  declaredVersion: '0.11.0',
  ...queue,
});
assert.equal(queueManifest.safeToResumeOrDeploy, false);
assert.equal(queueManifest.allWatchesPaused, true);
assert.equal(queueManifest.oldReceiptsImported, false);
assert.equal(queueManifest.stagedWatches, 2);
assert.equal(queueManifest.operatorApprovalId, 'job-reset-1');

const workflow = workflowHost(snapshot);
const workflowManifest = await stageLegacyWatchesPaused({
  sourceDir: legacyDir,
  targetDir: path.join(workDir, 'workflow-candidate'),
  expectedSourceSnapshotSha256: snapshot,
  declaredVersion: '0.11.0',
  ...workflow,
});
assert.equal(workflowManifest.safeToResumeOrDeploy, false);
assert.equal(workflowManifest.operatorApprovalId, 'wf-reset-9');
assert.equal(workflowManifest.stagedWatches, 2);
assert.deepEqual(await fileInventory(legacyDir), before);

async function assertPaused(dir, owner) {
  const expected = [
    { triggerId: 'synthetic-legacy-watch', version: '1', status: 'paused', connectionIds: [] },
    { triggerId: 'synthetic-legacy-watch-b', version: '1', status: 'paused', connectionIds: [] },
  ];
  const first = await listOwned(dir, owner);
  assert.deepEqual(first, expected);
  const second = await listOwned(dir, owner);
  assert.deepEqual(second, first);
  const foreign = await listOwned(dir, {
    type: 'owner', principal_id: 'different-owner', tenant_id: owner.tenant_id,
  });
  assert.deepEqual(foreign, []);
}

await assertPaused(path.join(workDir, 'queue-candidate'), queueOwner);
await assertPaused(path.join(workDir, 'workflow-candidate'), workflowOwner);

await assert.rejects(
  openOwned(legacyDir, queueOwner),
  error => error?.code === 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE',
);
const after = await fileInventory(legacyDir);
assert.deepEqual(after, before);
assert.equal(after.some(file => file.path.endsWith('pattern-v2-signature-contract.json')), false);

console.log(JSON.stringify({
  schema: 'ei-packed-legacy-recovery-consumer.v1',
  installedVersion: installed.version,
  sourceSnapshotSha256: snapshot,
  diagnoseCode: disposition.code,
  safeToResumeOrDeploy: false,
  migrationPerformed: false,
  independentProviderCertified: false,
  arbitrarySideEffectsExactlyOnce: false,
  queuePausedWatches: 2,
  workflowPausedWatches: 2,
  coldRestartStable: true,
  foreignOwnerVisible: 0,
  unknownVersionRefused: true,
  resetDenied: true,
  watchAuthDenied: true,
  tenantMismatchRefused: true,
  wrongSnapshotRefused: true,
  directV1OpenRefused: true,
  signatureMarkerAbsent: true,
  originalFileCount: after.length,
}));
