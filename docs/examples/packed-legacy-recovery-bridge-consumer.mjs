#!/usr/bin/env node
// Runnable packed-consumer documentation example for the draft 1.2.0
// host-neutral recovery bridge. Imports only public package subpaths.
// This file does not import repository source.
//
// Intended 1.2.0 specifier: mcp-event-intelligence/host/bridge
// Unpublished Slice S3 draft currently proposes:
//   mcp-event-intelligence/host/recovery/bridge
// If neither export is present, including when this file is run before S3
// is merged to main, the example reports unavailable and exits 0.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const intendedSpecifier = 'mcp-event-intelligence/host/bridge';
const s3DraftSpecifier = 'mcp-event-intelligence/host/recovery/bridge';
const expected = [
  'createLegacyRecoveryHostBridge',
  'openLegacyHostGapJournal',
  'openLegacyOfflineResetContract',
  'prepareLegacyHostRecovery',
  'sealLegacyOfflineResetContract',
];

function report(value) {
  console.log(JSON.stringify({
    schema: 'ei-packed-legacy-recovery-bridge-consumer.v1',
    intendedSpecifier,
    safeToResumeOrDeploy: false,
    migrationPerformed: false,
    independentProviderCertified: false,
    ...value,
  }));
}

function isMissingExport(error) {
  return error?.code === 'ERR_MODULE_NOT_FOUND' ||
    error?.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED';
}

async function readInstalledManifest() {
  const candidates = [
    path.join(process.cwd(), 'node_modules/mcp-event-intelligence/package.json'),
    path.join(path.dirname(fileURLToPath(import.meta.url)),
      'node_modules/mcp-event-intelligence/package.json'),
  ];
  for (const candidate of candidates) {
    try {
      return JSON.parse(await readFile(candidate, 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return null;
}

async function importBridge(specifier) {
  try {
    return { specifier, module: await import(specifier) };
  } catch (error) {
    if (isMissingExport(error)) return null;
    throw error;
  }
}

let recovery;
try {
  recovery = await import('mcp-event-intelligence/host/recovery');
} catch (error) {
  if (!isMissingExport(error)) throw error;
  report({
    available: false,
    reason: 'PACKAGE_NOT_INSTALLED',
    installedVersion: null,
    specifier: null,
    exports: [],
  });
  process.exit(0);
}

const installed = await readInstalledManifest();
if (installed && installed.name !== 'mcp-event-intelligence') {
  throw new Error('Installed package is not mcp-event-intelligence');
}

const loaded = await importBridge(intendedSpecifier) ??
  await importBridge(s3DraftSpecifier);

if (!loaded) {
  report({
    available: false,
    reason: 'BRIDGE_EXPORT_UNAVAILABLE',
    installedVersion: installed?.version ?? null,
    specifier: null,
    exports: [],
    declaredExports: Object.keys(installed?.exports ?? {}),
    recoveryExports: Object.keys(recovery).sort(),
  });
  process.exit(0);
}

const names = Object.keys(loaded.module).sort();
for (const name of expected) {
  if (typeof loaded.module[name] !== 'function') {
    throw new Error(loaded.specifier + ' is missing ' + name);
  }
}

let missingCapabilityRefused = false;
try {
  loaded.module.createLegacyRecoveryHostBridge({
    runtimeId: 'runtime',
    tenantId: 'tenant',
    authority: {},
    receipts: {},
    source: {},
    checkpoints: {},
  });
} catch (error) {
  missingCapabilityRefused = error?.code === 'RECOVERY_HOST_CAPABILITY_REQUIRED';
}
if (!missingCapabilityRefused) {
  throw new Error('Bridge must refuse missing host capabilities');
}

report({
  available: true,
  reason: null,
  installedVersion: installed?.version ?? null,
  specifier: loaded.specifier,
  usedIntendedSpecifier: loaded.specifier === intendedSpecifier,
  exports: expected,
  observedExports: names,
  recoveryExports: Object.keys(recovery).sort(),
  missingCapabilityRefused: true,
});
