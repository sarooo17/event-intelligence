// S3-06: packed consumer verification for ./host/recovery/bridge.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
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

function packList() {
  const out = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: repoRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  }));
  return out[0].files.map(f => f.path);
}

test('S3-06 packed tarball consumer imports ./host/recovery/bridge and existing public paths', async () => {
  const files = packList();
  for (const file of [
    'scripts/legacy-recovery-host.mjs',
    'scripts/legacy-recovery-host.d.mts',
    'scripts/host-recovery-bridge.mjs',
    'scripts/host-recovery-bridge.d.mts',
  ]) {
    assert.ok(files.includes(file), file + ' must be in the tarball');
  }
  assert.equal(
    files.some(file => /crypto/i.test(file) && file.startsWith('scripts/evidence/crypto')),
    false,
    'no experimental crypto evidence files added to the tarball',
  );

  let packedName = '';
  const consumer = await mkdtemp(path.join(os.tmpdir(), 'ei-v120-bridge-consumer-'));
  try {
    packedName = execFileSync('npm', ['pack', '--silent', '--ignore-scripts'], {
      cwd: repoRoot, encoding: 'utf8',
    }).trim().split('\n').at(-1);
    execFileSync('npm', ['init', '-y'], { cwd: consumer, stdio: 'ignore' });
    execFileSync('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund',
      path.join(repoRoot, packedName),
    ], { cwd: consumer, stdio: 'ignore' });

    await cp(
      path.join(repoRoot, 'docs/examples/packed-legacy-recovery-bridge-consumer.mjs'),
      path.join(consumer, 'packed-legacy-recovery-bridge-consumer.mjs'),
    );
    const stdout = execFileSync(process.execPath, ['packed-legacy-recovery-bridge-consumer.mjs'], {
      cwd: consumer,
      encoding: 'utf8',
      env: { ...process.env, NODE_PATH: '' },
    });
    const report = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(report.schema, 'ei-packed-legacy-recovery-bridge-consumer.v1');
    assert.equal(report.specifier, 'mcp-event-intelligence/host/recovery/bridge');
    assert.equal(report.available, true);
    assert.deepEqual(report.exports, EXPECTED_BRIDGE_EXPORTS);
    assert.equal(report.recoveryExportsUnchanged, true);
    assert.equal(report.safeToResumeOrDeploy, false);

    for (const subpath of CURRENT_PUBLIC_PATHS) {
      const spec = 'mcp-event-intelligence' + subpath.slice(1);
      execFileSync(process.execPath, [
        '--input-type=module', '-e', 'await import(' + JSON.stringify(spec) + ')',
      ], { cwd: consumer, stdio: 'ignore' });
    }

    const typed = path.join(consumer, 'bridge-consumer.mts');
    await writeFile(typed, [
      "import {",
      '  createLegacyRecoveryHostBridge,',
      '  openLegacyHostGapJournal,',
      '  prepareLegacyHostRecovery,',
      '  openLegacyOfflineResetContract,',
      '  sealLegacyOfflineResetContract,',
      "  type LegacyRecoveryHostRehearsal,",
      "} from 'mcp-event-intelligence/host/recovery/bridge';",
      'const names = [',
      '  createLegacyRecoveryHostBridge,',
      '  openLegacyHostGapJournal,',
      '  prepareLegacyHostRecovery,',
      '  openLegacyOfflineResetContract,',
      '  sealLegacyOfflineResetContract,',
      '];',
      'const rehearsal = { safeToResumeOrDeploy: false } as Pick<LegacyRecoveryHostRehearsal, "safeToResumeOrDeploy">;',
      'const refused: false = rehearsal.safeToResumeOrDeploy;',
      'void names;',
      'void refused;',
      '',
    ].join('\n'));
    execFileSync(process.execPath, [
      path.join(repoRoot, 'node_modules/typescript/bin/tsc'),
      '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck',
      '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
      '--target', 'ES2022', typed,
    ], { cwd: consumer, stdio: 'inherit', timeout: 30000 });

    const installedManifest = JSON.parse(await readFile(
      path.join(consumer, 'node_modules/mcp-event-intelligence/package.json'),
      'utf8',
    ));
    assert.equal(installedManifest.exports['./host/recovery/bridge'].import,
      './scripts/host-recovery-bridge.mjs');
  } finally {
    await rm(consumer, { recursive: true, force: true });
    if (packedName) await rm(path.join(repoRoot, packedName), { force: true });
  }
});
