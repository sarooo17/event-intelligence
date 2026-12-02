import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const legacyRoot = process.env.EI_V011_PACKAGE_ROOT;
const repoRoot = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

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
      } else throw new Error('Unexpected non-file in legacy store');
    }
  }
  await walk(dir);
  return files;
}

test('packed tarball recovery consumer refuses legacy startup and stages paused watches', {
  skip: !legacyRoot && 'Requires published mcp-event-intelligence@0.11.0 in EI_V011_PACKAGE_ROOT',
  timeout: 180000,
}, async () => {
  const published = JSON.parse(await readFile(path.join(legacyRoot, 'package.json'), 'utf8'));
  assert.equal(published.name, 'mcp-event-intelligence');
  assert.equal(published.version, '0.11.0');
  const candidate = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));
  let packedName = '';
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'ei-packed-recovery-'));
  const legacyDir = path.join(temporary, 'v011-home');
  const workDir = path.join(temporary, 'work');
  const consumerDir = path.join(temporary, 'consumer');
  try {
    const { PersistentEventStore: LegacyStore } = await import(pathToFileURL(
      path.join(legacyRoot, 'scripts/lib/persistent-event-store.mjs'),
    ).href);
    const old = new LegacyStore(legacyDir);
    await old.init();
    for (const triggerId of ['synthetic-legacy-watch', 'synthetic-legacy-watch-b']) {
      await old.putTrigger({
        triggerId,
        version: '1',
        clauses: [{
          id: 'signal',
          event: 'fixture.changed',
          serverId: 'fixture',
          arguments: {},
          where: [],
        }],
        pattern: { version: '2', root: { kind: 'event', ref: 'signal' } },
        withinMs: 60_000,
        target: { runtime: 'queue-or-workflow', kind: 'task', id: 'legacy-owner-task' },
      });
      await old.setTriggerState(triggerId, '1', 'active', {
        type: 'agent', principal_id: 'synthetic-owner',
      }, {
        owner: { type: 'owner', principal_id: 'synthetic-owner', tenant_id: 'fixture' },
        connectionIds: ['fixture-connection'],
      });
    }
    await old.ensureWakeDelivery({
      wakeId: 'synthetic-old-wake',
      triggerId: 'synthetic-legacy-watch',
      triggerVersion: '1',
      matchId: 'synthetic-old-match',
      runtime: 'queue-or-workflow',
    });
    const claimed = await old.claimWakeDelivery('synthetic-old-wake', {
      workerId: 'fixture-v011-worker',
    });
    assert.equal(claimed?.status, 'claimed');
    const delivered = await old.completeWakeDelivery('synthetic-old-wake', {
      workerId: 'fixture-v011-worker',
      runtimeReceiptId: 'synthetic-prior-host-receipt',
    });
    assert.equal(delivered?.status, 'delivered');
    await old.close();
    const reopened = new LegacyStore(legacyDir);
    await reopened.init();
    assert.equal(reopened.listTriggers().length, 2);
    assert.equal(
      reopened.getWakeDelivery('synthetic-old-wake')?.runtimeReceiptId,
      'synthetic-prior-host-receipt',
    );
    await reopened.close();

    const before = await fileInventory(legacyDir);
    await mkdir(consumerDir, { recursive: true });
    await mkdir(workDir, { recursive: true });
    packedName = execFileSync('npm', ['pack', '--silent'], {
      cwd: repoRoot,
      encoding: 'utf8',
    }).trim().split('\n').at(-1);
    const tarball = path.join(repoRoot, packedName);
    execFileSync('npm', ['init', '-y'], { cwd: consumerDir, encoding: 'utf8' });
    execFileSync('npm', [
      'install', '--ignore-scripts', '--no-audit', '--no-fund', tarball,
    ], { cwd: consumerDir, encoding: 'utf8' });
    await cp(
      path.join(repoRoot, 'docs/examples/packed-legacy-recovery-consumer.mjs'),
      path.join(consumerDir, 'packed-legacy-recovery-consumer.mjs'),
    );
    const stdout = execFileSync(process.execPath, ['packed-legacy-recovery-consumer.mjs'], {
      cwd: consumerDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_PATH: '',
        EI_LEGACY_STORE: legacyDir,
        EI_WORK_DIR: workDir,
        EI_EXPECTED_PACKAGE_VERSION: candidate.version,
      },
      timeout: 180000,
    });
    const report = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(report.schema, 'ei-packed-legacy-recovery-consumer.v1');
    assert.equal(report.installedVersion, candidate.version);
    assert.equal(report.diagnoseCode, 'LEGACY_V011_STARTUP_UNSUPPORTED');
    assert.equal(report.safeToResumeOrDeploy, false);
    assert.equal(report.migrationPerformed, false);
    assert.equal(report.independentProviderCertified, false);
    assert.equal(report.arbitrarySideEffectsExactlyOnce, false);
    assert.equal(report.queuePausedWatches, 2);
    assert.equal(report.workflowPausedWatches, 2);
    assert.equal(report.coldRestartStable, true);
    assert.equal(report.foreignOwnerVisible, 0);
    assert.equal(report.directV1OpenRefused, true);
    assert.equal(report.signatureMarkerAbsent, true);
    assert.equal(report.unknownVersionRefused, true);
    assert.equal(report.resetDenied, true);
    assert.equal(report.watchAuthDenied, true);
    assert.equal(report.tenantMismatchRefused, true);
    assert.equal(report.wrongSnapshotRefused, true);
    assert.deepEqual(await fileInventory(legacyDir), before);
    const rollback = new LegacyStore(legacyDir);
    await rollback.init();
    assert.equal(
      rollback.getWakeDelivery('synthetic-old-wake')?.runtimeReceiptId,
      'synthetic-prior-host-receipt',
    );
    await rollback.close();
  } finally {
    await rm(temporary, { recursive: true, force: true });
    if (packedName) await rm(path.join(repoRoot, packedName), { force: true });
  }
});
