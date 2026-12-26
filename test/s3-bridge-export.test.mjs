// S3: public ./host/recovery/bridge export. Default D2 is separate-subpath.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as shim from '../scripts/host-recovery-bridge.mjs';
import * as local from '../scripts/legacy-recovery-host.mjs';
import * as recovery from '../scripts/host-recovery.mjs';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

const EXPECTED_BRIDGE_EXPORTS = [
  'createLegacyRecoveryHostBridge',
  'openLegacyHostGapJournal',
  'openLegacyOfflineResetContract',
  'prepareLegacyHostRecovery',
  'sealLegacyOfflineResetContract',
];
const CURRENT_PUBLIC_PATHS = [
  '.', './host', './host/recovery', './host/recovery/bridge', './provider',
  './provider/erpnext', './embedded', './observability', './conformance',
  './storage/postgres', './storage/postgres/archive',
  './storage/postgres/restore', './storage/postgres/audit-archive',
  './diagnostics',
];
const BRIDGE_PACKED_FILES = [
  'scripts/legacy-recovery-host.mjs',
  'scripts/legacy-recovery-host.d.mts',
  'scripts/host-recovery-bridge.mjs',
  'scripts/host-recovery-bridge.d.mts',
];

function packList(cwd = root) {
  const out = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }));
  return out[0].files.map(f => f.path);
}

test('S3-01 the public shim exposes exactly the 5 repository-local bridge functions', () => {
  assert.deepEqual(Object.keys(shim).sort(), EXPECTED_BRIDGE_EXPORTS);
  for (const name of EXPECTED_BRIDGE_EXPORTS) {
    assert.equal(typeof shim[name], 'function', name);
    assert.equal(shim[name], local[name], name + ' must be the same implementation');
  }
});

test('S3-02 the public .d.mts declares the same 5 functions and fail-closed flags', async () => {
  const dts = await readFile(path.join(root, 'scripts/host-recovery-bridge.d.mts'), 'utf8');
  const localDts = await readFile(path.join(root, 'scripts/legacy-recovery-host.d.mts'), 'utf8');
  assert.equal(dts, localDts);
  for (const name of EXPECTED_BRIDGE_EXPORTS) {
    assert.match(dts, new RegExp('export function ' + name + '\\('), name);
  }
  assert.match(dts, /safeToResumeOrDeploy: false/);
  assert.match(dts, /independentProviderCertified: false/);
});

test('S3-03 the packed tarball includes the bridge subpath and keeps the CLI preflight private', async () => {
  const manifest = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const files = packList();
  for (const file of BRIDGE_PACKED_FILES) {
    assert.equal(files.includes(file), true, file + ' must be in the tarball');
  }
  assert.equal(files.includes('scripts/upgrade-v011-jsonl-preflight.mjs'), false);
  assert.deepEqual(Object.keys(manifest.exports).sort(), [...CURRENT_PUBLIC_PATHS].sort());
  assert.deepEqual(manifest.exports['./host/recovery/bridge'], {
    types: './scripts/host-recovery-bridge.d.mts',
    import: './scripts/host-recovery-bridge.mjs',
  });
  assert.equal(manifest.version, '1.1.1');
});

test('S3-04 ./host/recovery remains the offline surface with 4 exports', () => {
  assert.deepEqual(Object.keys(recovery).sort(), [
    'LegacyJsonlPreflightError',
    'diagnoseUnsupportedLegacyStartup',
    'inspectLegacyJsonlStore',
    'stageLegacyWatchesPaused',
  ]);
});

test('S3-05 missing host capabilities or invalid identity are refused', () => {
  assert.throws(() => shim.createLegacyRecoveryHostBridge({
    runtimeId: 'runtime', tenantId: 'tenant',
    authority: {}, receipts: {}, source: {}, checkpoints: {},
  }), error => error?.code === 'RECOVERY_HOST_CAPABILITY_REQUIRED');
  assert.throws(() => shim.createLegacyRecoveryHostBridge({}),
    error => error?.code === 'RECOVERY_HOST_IDENTITY_REQUIRED');
  assert.throws(() => shim.createLegacyRecoveryHostBridge({
    runtimeId: 'runtime', tenantId: 'tenant', scopeId: 'other',
    authority: { assertExclusive() {} }, receipts: { lookup() {} },
    source: { attestContinuity() {} }, checkpoints: { readDurable() {} },
  }), error => error?.code === 'RECOVERY_HOST_IDENTITY_REQUIRED');
});

test('S3-07 existing bridge suites still target the same implementation', async () => {
  const portable = await readFile(path.join(root, 'test/v011-portable-host-recovery.test.mjs'), 'utf8');
  const reset = await readFile(path.join(root, 'test/v011-offline-reset-reconciliation.test.mjs'), 'utf8');
  const journal = await readFile(path.join(root, 'test/v011-host-gap-journal.test.mjs'), 'utf8');
  assert.match(portable, /legacy-recovery-host\.mjs/);
  assert.match(reset, /legacy-recovery-host\.mjs/);
  assert.match(journal, /v011-host-gap-journal\.mjs/);
  assert.equal(shim.openLegacyHostGapJournal, local.openLegacyHostGapJournal);
  execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    '--target', 'ES2022', 'test/fixtures/host-recovery-bridge-public-types.mts',
  ], { cwd: root, stdio: 'inherit', timeout: 30000 });
});
