import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as recovery from '../scripts/host-recovery.mjs';
import { PersistentEventStore } from '../scripts/lib/persistent-event-store.mjs';

const root = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

async function inventory(dir) {
  const files = [];
  async function walk(folder, relative = '') {
    let entries = [];
    try { entries = await readdir(folder, { withFileTypes: true }); }
    catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(relative, entry.name);
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full, rel);
      else {
        const bytes = await readFile(full);
        files.push(rel.replaceAll(path.sep, '/') + ':' +
          createHash('sha256').update(bytes).digest('hex'));
      }
    }
  }
  await walk(dir);
  return files;
}

test('public recovery entry exports only offline inventory, paused recreation and refusal', () => {
  assert.deepEqual(Object.keys(recovery).sort(), [
    'LegacyJsonlPreflightError',
    'diagnoseUnsupportedLegacyStartup',
    'inspectLegacyJsonlStore',
    'stageLegacyWatchesPaused',
  ]);
  const entry = readFileSync(path.join(root, 'scripts/host-recovery.mjs'), 'utf8');
  const disposition = readFileSync(path.join(root, 'scripts/lib/v011-legacy-startup-disposition.mjs'), 'utf8');
  assert.match(entry, /are not exported/);
  assert.doesNotMatch(entry + disposition,
    /from '\.\/legacy-recovery-host|from '\.\/lib\/v011-host-gap-journal|from '\.\/lib\/v011-offline-reset|from '\.\/lib\/v011-legacy-receipt-source-fence/);
  execFileSync(process.execPath, [
    'node_modules/typescript/bin/tsc',
    '--ignoreConfig', '--noEmit', '--strict', '--skipLibCheck',
    '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
    '--target', 'ES2022', 'test/fixtures/host-recovery-public-types.mts',
  ], { cwd: root, stdio: 'inherit', timeout: 30000 });
});

test('unsupported legacy startup returns a refusal and does not change the directory', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'ei-legacy-disposition-'));
  try {
    const home = path.join(dir, 'home');
    await writeFile(path.join(dir, 'placeholder'), '');
    const missing = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home,
      declaredVersion: '0.11.0',
    });
    assert.equal(missing.code, 'NOT_A_DIRECTORY');
    assert.equal(missing.safeToResumeOrDeploy, false);
    assert.equal(missing.oldRuntimeAndStoreMustBeRetained, true);
    assert.equal(missing.migrationPerformed, false);

    await mkdir(home, { recursive: true });
    await writeFile(path.join(home, 'triggers.jsonl'), JSON.stringify({
      triggerId: 'synthetic', version: '1',
    }) + '\n');
    const before = await inventory(home);
    const populated = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home,
      declaredVersion: '0.11.0',
    });
    assert.equal(populated.code, 'LEGACY_V011_STARTUP_UNSUPPORTED');
    assert.equal(populated.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
    assert.equal(populated.resumeAuthorized, false);
    assert.equal(populated.automationSilentlyDisabled, false);
    assert.equal(populated.signatureMarkerRewriteAuthorized, false);
    assert.equal(populated.resetIsLossless, false);
    assert.equal(populated.arbitrarySideEffectsExactlyOnce, false);
    assert.equal(populated.independentProviderCertified, false);
    assert.equal(populated.startupAttempted, false);
    assert.equal(populated.expectedV1StartupError, 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE');
    assert.equal(populated.inventory.migrationPerformed, false);
    assert.deepEqual(await inventory(home), before);

    const unknown = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home,
      declaredVersion: '1.0.0',
    });
    assert.equal(unknown.code, 'UNSUPPORTED_SOURCE_VERSION');
    assert.equal(unknown.inventory, null);
    assert.deepEqual(await inventory(home), before);

    const option = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home,
      declaredVersion: '0.11.0',
      resume: true,
    });
    assert.equal(option.code, 'UNSUPPORTED_RECOVERY_OPTION');
    assert.deepEqual(await inventory(home), before);

    let authorized = 0;
    await assert.rejects(
      recovery.stageLegacyWatchesPaused({
        sourceDir: home,
        targetDir: path.join(dir, 'candidate'),
        expectedSourceSnapshotSha256: populated.sourceSnapshotSha256,
        declaredVersion: '0.11.0',
        authorizeReset: async () => {
          authorized += 1;
          return null;
        },
        authorizeWatch: async () => null,
      }),
      error => error instanceof recovery.LegacyJsonlPreflightError &&
        error.code === 'UNSAFE_LEGACY_WATCH_OR_RECEIPT_STATE',
    );
    assert.equal(authorized, 0);
    assert.deepEqual(await inventory(home), before);
    assert.deepEqual(await inventory(path.join(dir, 'candidate')), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('event-source or derived-contract history alone predicts the signature refusal', async () => {
  for (const [name, row] of [
    ['event-sources.jsonl', { sourceId: 's', connectionId: 'c', eventName: 'e' }],
    ['derived-contracts.jsonl', { contractId: 'legacy-contract' }],
    ['partition-leases.jsonl', { partitionId: 'legacy-partition' }],
    ['mcp-events.jsonl', { sequence: 1, fixture: true }],
  ]) {
    const home = await mkdtemp(path.join(os.tmpdir(), 'ei-legacy-shape-'));
    try {
      await writeFile(path.join(home, name), JSON.stringify(row) + '\n');
      const before = await inventory(home);
      const disposition = await recovery.diagnoseUnsupportedLegacyStartup({
        dataDir: home, declaredVersion: '0.11.0',
      });
      assert.equal(disposition.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
      assert.equal(disposition.expectedV1StartupError,
        'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE');
      assert.deepEqual(await inventory(home), before);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
});

test('empty JSONL directory stays unpredictable and a fresh v1 store still initializes', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ei-legacy-empty-'));
  try {
    const before = await inventory(home);
    const disposition = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home, declaredVersion: '0.11.0',
    });
    assert.equal(disposition.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
    assert.equal(disposition.code, 'LEGACY_PROVENANCE_UNVERIFIED');
    assert.equal(disposition.expectedV1StartupError, null);
    assert.deepEqual(await inventory(home), before);

    const store = new PersistentEventStore(home);
    await store.init();
    await store.close();
    const marker = JSON.parse(await readFile(
      path.join(home, 'pattern-v2-signature-contract.json'), 'utf8'));
    assert.equal(marker.component, 'pattern_v2_candidate_signature');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('cursor or audit history alone predicts the signature refusal and leaves bytes unchanged', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ei-legacy-history-only-'));
  try {
    for (const name of ['mcp-client-states.jsonl', 'audit.jsonl']) {
      await writeFile(path.join(home, name), JSON.stringify({ fixture: true }) + '\n');
    }
    const before = await inventory(home);
    const disposition = await recovery.diagnoseUnsupportedLegacyStartup({
      dataDir: home, declaredVersion: '0.11.0',
    });
    assert.equal(disposition.code, 'LEGACY_V011_STARTUP_UNSUPPORTED');
    assert.equal(disposition.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
    assert.equal(disposition.startupAttempted, false);
    assert.equal(disposition.expectedV1StartupError,
      'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE');
    assert.equal(disposition.startupCompatible, false);
    assert.equal(disposition.safeToResumeOrDeploy, false);
    assert.deepEqual(await inventory(home), before);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
