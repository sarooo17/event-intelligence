#!/usr/bin/env node
// Clean-room consumer of a packed tarball. Imports only public package
// subpaths. This file does not import repository source.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const specifier = 'mcp-event-intelligence/host/recovery/bridge';
const expected = [
  'createLegacyRecoveryHostBridge',
  'openLegacyHostGapJournal',
  'openLegacyOfflineResetContract',
  'prepareLegacyHostRecovery',
  'sealLegacyOfflineResetContract',
];
const existingPublicPaths = [
  'mcp-event-intelligence',
  'mcp-event-intelligence/host',
  'mcp-event-intelligence/host/recovery',
  'mcp-event-intelligence/provider',
  'mcp-event-intelligence/provider/erpnext',
  'mcp-event-intelligence/embedded',
  'mcp-event-intelligence/observability',
  'mcp-event-intelligence/conformance',
  'mcp-event-intelligence/storage/postgres',
  'mcp-event-intelligence/storage/postgres/archive',
  'mcp-event-intelligence/storage/postgres/restore',
  'mcp-event-intelligence/storage/postgres/audit-archive',
  'mcp-event-intelligence/diagnostics',
];

const installed = JSON.parse(await readFile(new URL(
  './node_modules/mcp-event-intelligence/package.json',
  import.meta.url,
), 'utf8'));
assert.equal(installed.name, 'mcp-event-intelligence');

const bridge = await import(specifier);
assert.deepEqual(Object.keys(bridge).sort(), expected);
for (const name of expected) {
  assert.equal(typeof bridge[name], 'function', name);
}

const recovery = await import('mcp-event-intelligence/host/recovery');
assert.deepEqual(Object.keys(recovery).sort(), [
  'LegacyJsonlPreflightError',
  'diagnoseUnsupportedLegacyStartup',
  'inspectLegacyJsonlStore',
  'stageLegacyWatchesPaused',
]);

assert.throws(() => bridge.createLegacyRecoveryHostBridge({
  runtimeId: 'runtime', tenantId: 'tenant',
  authority: {}, receipts: {}, source: {}, checkpoints: {},
}), error => error?.code === 'RECOVERY_HOST_CAPABILITY_REQUIRED');
assert.throws(() => bridge.createLegacyRecoveryHostBridge({}),
  error => error?.code === 'RECOVERY_HOST_IDENTITY_REQUIRED');

for (const path of existingPublicPaths) {
  const module = await import(path);
  assert.ok(Object.keys(module).length > 0, path + ' must remain importable');
}

console.log(JSON.stringify({
  schema: 'ei-packed-legacy-recovery-bridge-consumer.v1',
  specifier,
  available: true,
  installedVersion: installed.version,
  exports: expected,
  recoveryExportsUnchanged: true,
  existingPublicPaths: existingPublicPaths.length,
  safeToResumeOrDeploy: false,
}));
