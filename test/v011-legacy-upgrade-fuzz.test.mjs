import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PersistentEventStore } from '../scripts/lib/persistent-event-store.mjs';
import { diagnoseUnsupportedLegacyStartup } from '../scripts/lib/v011-legacy-startup-disposition.mjs';
import {
  inspectLegacyJsonlStore,
  LegacyJsonlPreflightError,
} from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';
import { stageLegacyWatchesPaused } from '../scripts/lib/v011-jsonl-paused-recovery.mjs';

// Additive hardening for the 0.11 fail-closed JSONL guard and the offline
// recovery preflight/staging path. These fixtures never touch an owner Home,
// never claim a lossless upgrade, and never authorize resume or deploy.
const DECLARED = { declaredVersion: '0.11.0' };
const MARKER = 'pattern-v2-signature-contract.json';
const SIGNATURE_INCOMPATIBLE = 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE';
const KNOWN_LEGACY_FILES = [
  'wakes.jsonl',
  'wake-deliveries.jsonl',
  'triggers.jsonl',
  'trigger-states.jsonl',
  'event-sources.jsonl',
  'trigger-matches.jsonl',
  'mcp-events.jsonl',
  'mcp-client-states.jsonl',
  'temporal-deadlines.jsonl',
  'derived-events.jsonl',
  'derived-contracts.jsonl',
  'semantic-decision-cache.jsonl',
  'partition-leases.jsonl',
  'audit.jsonl',
];
const USER_NAMED_ZERO_BYTE_FILES = [
  'events.jsonl',
  'watches.jsonl',
  'wake-deliveries.jsonl',
  'cursors.json',
  'occurrences.jsonl',
];

const row = value => JSON.stringify(value) + '\n';
const preflightCode = wanted => error =>
  error instanceof LegacyJsonlPreflightError && error.code === wanted;
const signatureRefusal = error => error?.code === SIGNATURE_INCOMPATIBLE;

const watcher = (id = 'fuzz-watch') => ({
  triggerId: id,
  version: '1',
  conditionOnly: true,
  clauses: [{
    id: 'a', event: 'fixture.changed', serverId: 'fixture', where: [], arguments: {},
  }],
  pattern: { version: '2', root: { kind: 'event', ref: 'a' } },
  withinMs: 60_000,
});

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function snapshot(dir) {
  const files = [];
  async function walk(root, relative = '') {
    let entries;
    try {
      entries = await readdir(root, { withFileTypes: true });
    } catch (error) {
      if (error?.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(relative, entry.name);
      const full = path.join(root, entry.name);
      const stat = await lstat(full);
      if (stat.isDirectory()) {
        files.push({
          path: rel.replaceAll(path.sep, '/'),
          kind: 'dir',
          mtimeMs: stat.mtimeMs,
          mode: stat.mode,
        });
        await walk(full, rel);
        continue;
      }
      if (stat.isSymbolicLink()) {
        files.push({
          path: rel.replaceAll(path.sep, '/'),
          kind: 'symlink',
          mtimeMs: stat.mtimeMs,
          mode: stat.mode,
        });
        continue;
      }
      const bytes = await readFile(full);
      files.push({
        path: rel.replaceAll(path.sep, '/'),
        kind: 'file',
        sha256: createHash('sha256').update(bytes).digest('hex'),
        bytes: bytes.length,
        mtimeMs: stat.mtimeMs,
        mode: stat.mode,
      });
    }
  }
  const rootStat = await lstat(dir);
  files.push({
    path: '.',
    kind: rootStat.isDirectory() ? 'dir' : 'other',
    mtimeMs: rootStat.mtimeMs,
    mode: rootStat.mode,
  });
  await walk(dir);
  return files;
}

function fileList(entries) {
  return entries.map(entry => entry.path);
}

async function withHome(run) {
  // Keep source and any staging candidate under one managed root so cleanup
  // still removes a candidate if a future regression actually creates it.
  // The candidate cannot live inside the source: staging refuses overlap.
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-fuzz-'));
  const home = path.join(root, 'legacy');
  await mkdir(home);
  try {
    await run(home);
  } finally {
    await chmod(home, 0o700).catch(() => {});
    await chmod(root, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
}

async function assertUnchanged(dir, before, label) {
  const after = await snapshot(dir);
  assert.deepEqual(fileList(after), fileList(before), label + ' file list');
  assert.deepEqual(
    after.map(({ path: filePath, kind, sha256, bytes, mode }) =>
      ({ path: filePath, kind, sha256, bytes, mode })),
    before.map(({ path: filePath, kind, sha256, bytes, mode }) =>
      ({ path: filePath, kind, sha256, bytes, mode })),
    label + ' bytes/mode',
  );
  for (let i = 0; i < before.length; i += 1) {
    assert.equal(after[i].mtimeMs, before[i].mtimeMs, label + ' mtime ' + before[i].path);
  }
}

async function assertNoMarker(dir) {
  await assert.rejects(readFile(path.join(dir, MARKER)), { code: 'ENOENT' });
}

async function refuseStartupWithoutMarker(dir) {
  const before = await snapshot(dir);
  await assert.rejects(new PersistentEventStore(dir).init());
  await assertUnchanged(dir, before, 'startup refusal');
  await assertNoMarker(dir);
}

async function inspectRepeatedly(dir, times = 3) {
  const before = await snapshot(dir);
  const reports = [];
  for (let i = 0; i < times; i += 1) {
    reports.push(await inspectLegacyJsonlStore(dir, DECLARED));
    await assertUnchanged(dir, before, 'inspectLegacyJsonlStore call ' + (i + 1));
  }
  for (const report of reports) {
    assert.equal(report.status, 'blocked');
    assert.equal(report.migrationPerformed, false);
    assert.equal(report.sourceReadOnly, true);
    assert.equal(report.sourceSnapshotSha256, reports[0].sourceSnapshotSha256);
  }
  return reports[0];
}

async function diagnoseWithoutMutation(dir) {
  const before = await snapshot(dir);
  const markerBefore = await readFile(path.join(dir, MARKER)).catch(error => {
    if (error?.code === 'ENOENT') return null;
    throw error;
  });
  const disposition = await diagnoseUnsupportedLegacyStartup({
    dataDir: dir,
    declaredVersion: '0.11.0',
  });
  await assertUnchanged(dir, before, 'diagnoseUnsupportedLegacyStartup');
  assert.equal(disposition.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
  assert.equal(disposition.safeToResumeOrDeploy, false);
  assert.equal(disposition.migrationPerformed, false);
  assert.equal(disposition.sourceMutatedByThisCall, false);
  assert.equal(disposition.signatureMarkerRewriteAuthorized, false);
  if (markerBefore === null) await assertNoMarker(dir);
  else assert.deepEqual(await readFile(path.join(dir, MARKER)), markerBefore);
  return disposition;
}

async function stageMustRefuse(sourceDir, expectedCode) {
  const targetDir = path.join(path.dirname(sourceDir), 'paused-candidate');
  const before = await snapshot(sourceDir);
  await assert.rejects(
    stageLegacyWatchesPaused({
      sourceDir,
      targetDir,
      declaredVersion: '0.11.0',
      expectedSourceSnapshotSha256: 'a'.repeat(64),
      authorizeReset: async () => {
        throw new Error('authorizeReset must not run for adversarial source');
      },
      authorizeWatch: async () => {
        throw new Error('authorizeWatch must not run for adversarial source');
      },
    }),
    error => error?.code === expectedCode,
  );
  await assertUnchanged(sourceDir, before, 'staging refusal');
  await assert.rejects(readdir(targetDir), { code: 'ENOENT' });
}

test('truncated JSONL and trailing garbage refuse without writing a signature marker', async () => {
  const cases = [
    ['triggers.jsonl', '{"triggerId":"partial","version":"1"'],
    ['triggers.jsonl', row({ triggerId: 'ok', version: '1' }) + '{"triggerId":"cut"'],
    ['wake-deliveries.jsonl', row({ wakeId: 'w1', status: 'delivered', runtimeReceiptId: 'r' }) + 'TRAILING'],
    ['mcp-events.jsonl', '{"sequence":1,"serverId":"fixture"'],
    ['mcp-client-states.jsonl', row({ connectionId: 'c', eventName: 'e', cursor: 'x' }) + '\x00\x01\x02'],
    ['audit.jsonl', '{}\nnot-json-bytes'],
  ];
  for (const [name, contents] of cases) {
    await withHome(async home => {
      await writeFile(path.join(home, name), contents);
      await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
        preflightCode('INVALID_JSONL_RECORD'));
      const disposition = await diagnoseWithoutMutation(home);
      assert.equal(disposition.code, 'INVALID_JSONL_RECORD');
      await refuseStartupWithoutMarker(home);
      await stageMustRefuse(home, 'INVALID_JSONL_RECORD');
    });
  }
});

test('invalid UTF-8, BOM and NUL bytes fail closed or inventory as unmarked legacy rows', async () => {
  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), Buffer.concat([
      Buffer.from([0xEF, 0xBB, 0xBF]),
      Buffer.from(row({ triggerId: 'bom', version: '1' })),
    ]));
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    await refuseStartupWithoutMarker(home);
  });

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'),
      Buffer.from('\ufeff{"triggerId":"utf16","version":"1"}\n', 'utf16le'));
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    await refuseStartupWithoutMarker(home);
  });

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'),
      Buffer.from('{"triggerId":"nul\u0000id","version":"1"}\n'));
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    await refuseStartupWithoutMarker(home);
  });

  await withHome(async home => {
    // Node's UTF-8 decoder replaces isolated invalid bytes. The resulting
    // object is still an unmarked persisted row, so startup must refuse.
    await writeFile(path.join(home, 'triggers.jsonl'), Buffer.concat([
      Buffer.from('{"triggerId":"'),
      Buffer.from([0xff, 0xfe, 0x80]),
      Buffer.from('","version":"1"}\n'),
    ]));
    const report = await inspectRepeatedly(home);
    assert.equal(report.scopes[0].counts.totalWatches, 1);
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'LEGACY_V011_STARTUP_UNSUPPORTED');
    assert.equal(disposition.expectedV1StartupError, SIGNATURE_INCOMPATIBLE);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });
});

test('zero-byte known 0.11 files stay read-only at inspect; unrecognized zero-byte names refuse', async () => {
  await withHome(async home => {
    for (const name of KNOWN_LEGACY_FILES) {
      await writeFile(path.join(home, name), '');
    }
    const report = await inspectRepeatedly(home);
    assert.equal(report.scopes[0].counts.totalWatches, 0);
    assert.equal(report.scopes[0].counts.latestDeliveries, 0);
    assert.equal(report.scopes[0].counts.mcpCursorUpdates, 0);
    assert.equal(report.scopes[0].counts.oldPatternHistoryRows, 0);
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'LEGACY_PROVENANCE_UNVERIFIED');
    assert.equal(disposition.expectedV1StartupError, null);
    const beforeInit = await snapshot(home);
    const store = new PersistentEventStore(home);
    await store.init();
    await store.close();
    const afterInit = await snapshot(home);
    for (const name of KNOWN_LEGACY_FILES) {
      const beforeFile = beforeInit.find(entry => entry.path === name);
      const afterFile = afterInit.find(entry => entry.path === name);
      assert.equal(afterFile.sha256, beforeFile.sha256);
      assert.equal(afterFile.bytes, 0);
    }
  });

  await withHome(async home => {
    for (const name of USER_NAMED_ZERO_BYTE_FILES) {
      await writeFile(path.join(home, name), '');
    }
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY'));
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY');
    await stageMustRefuse(home, 'UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY');
  });
});

test('mixed marked and unmarked 0.11 files refuse offline recovery without rewriting a marker', async () => {
  const markerBodies = [
    JSON.stringify({ component: 'pattern_v2_candidate_signature', version: 2 }) + '\n',
    JSON.stringify({ component: 'pattern_v2_candidate_signature', version: 999 }) + '\n',
    '{not-a-manifest',
    '',
  ];
  for (const markerBody of markerBodies) {
    await withHome(async home => {
      await writeFile(path.join(home, 'triggers.jsonl'), row({ triggerId: 'legacy', version: '1' }));
      await writeFile(path.join(home, 'wake-deliveries.jsonl'),
        row({ wakeId: 'legacy-wake', status: 'delivered', runtimeReceiptId: 'old' }));
      await writeFile(path.join(home, MARKER), markerBody);
      const markerBefore = await readFile(path.join(home, MARKER));
      await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
        preflightCode('UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY'));
      const disposition = await diagnoseWithoutMutation(home);
      assert.equal(disposition.code, 'UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY');
      await stageMustRefuse(home, 'UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY');
      assert.deepEqual(await readFile(path.join(home, MARKER)), markerBefore);
    });
  }

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), row({ triggerId: 'legacy', version: '1' }));
    await writeFile(path.join(home, MARKER), '{');
    const markerBefore = await readFile(path.join(home, MARKER));
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    assert.deepEqual(await readFile(path.join(home, MARKER)), markerBefore);
  });

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), row(watcher('mixed-watch')));
    await writeFile(path.join(home, 'wake-deliveries.jsonl'), '');
    await writeFile(path.join(home, 'mcp-client-states.jsonl'), '');
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.expectedV1StartupError, SIGNATURE_INCOMPATIBLE);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });
});

test('duplicate keys, nested payloads, oversized files and whitespace-only files stay fail-closed', async () => {
  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'),
      '{"triggerId":"first","triggerId":"second","version":"1"}\n');
    const report = await inspectRepeatedly(home);
    assert.equal(report.scopes[0].counts.totalWatches, 1);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });

  await withHome(async home => {
    let nested = '0';
    for (let i = 0; i < 4000; i += 1) nested = '{"n":' + nested + '}';
    await writeFile(path.join(home, 'triggers.jsonl'),
      '{"triggerId":"deep","version":"1","payload":' + nested + '}\n');
    const report = await inspectRepeatedly(home);
    assert.equal(report.scopes[0].counts.totalWatches, 1);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });

  await withHome(async home => {
    const oversized = '{"triggerId":"big","version":"1","pad":"' +
      'x'.repeat(16 * 1024 * 1024) + '"}\n';
    await writeFile(path.join(home, 'triggers.jsonl'), oversized);
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('UNSAFE_FILE'));
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'UNSAFE_FILE');
  });

  await withHome(async home => {
    const rows = Array.from({ length: 25001 }, (_, index) =>
      JSON.stringify({ fixture: index })).join('\n') + '\n';
    await writeFile(path.join(home, 'audit.jsonl'), rows);
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('TOO_MANY_ROWS'));
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'TOO_MANY_ROWS');
    await refuseStartupWithoutMarker(home);
  });

  for (const contents of ['   \n', '\t\n\t\n', ' \n{"triggerId":"t","version":"1"}\n']) {
    await withHome(async home => {
      await writeFile(path.join(home, 'triggers.jsonl'), contents);
      await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
        preflightCode('INVALID_JSONL_RECORD'));
      await refuseStartupWithoutMarker(home);
    });
  }

  await withHome(async home => {
    // Preflight rejects blank JSONL lines. The live store drops empty lines,
    // so a newline-only file is not unmarked persisted state. Inspect still
    // must not rewrite the file.
    await writeFile(path.join(home, 'triggers.jsonl'), '\n\n');
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    const disposition = await diagnoseWithoutMutation(home);
    assert.equal(disposition.code, 'INVALID_JSONL_RECORD');
  });

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), 'null\n');
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });

  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), '[{"triggerId":"t","version":"1"}]\n');
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('INVALID_JSONL_RECORD'));
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
  });
});

test('read-only directories and symlink edges refuse without mutating the legacy tree', async () => {
  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), row({ triggerId: 'ro', version: '1' }));
    await chmod(home, 0o555);
    const report = await inspectRepeatedly(home);
    assert.equal(report.scopes[0].counts.totalWatches, 1);
    await diagnoseWithoutMutation(home);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
    await chmod(home, 0o700);
  });

  await withHome(async home => {
    await chmod(home, 0o555);
    await inspectRepeatedly(home);
    await diagnoseWithoutMutation(home);
    await assert.rejects(new PersistentEventStore(home).init(), error => error?.code === 'EACCES');
    await assertNoMarker(home);
    await chmod(home, 0o700);
  });

  await withHome(async home => {
    const outside = path.join(path.dirname(home), path.basename(home) + '-outside.jsonl');
    await writeFile(outside, row({ triggerId: 'symlink-target', version: '1' }));
    try {
      await symlink(outside, path.join(home, 'triggers.jsonl'));
      await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
        preflightCode('UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY'));
      await diagnoseWithoutMutation(home);
      await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
      await assertNoMarker(home);
      assert.equal(await readFile(outside, 'utf8'), row({ triggerId: 'symlink-target', version: '1' }));
    } finally {
      await rm(outside, { force: true });
    }
  });

  await withHome(async home => {
    await symlink(path.join(home, 'missing.jsonl'), path.join(home, 'triggers.jsonl'));
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY'));
    await diagnoseWithoutMutation(home);
  });

  const real = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-fuzz-real-'));
  const link = real + '-link';
  try {
    await writeFile(path.join(real, 'triggers.jsonl'), row({ triggerId: 'via-link', version: '1' }));
    await symlink(real, link);
    await assert.rejects(inspectLegacyJsonlStore(link, DECLARED),
      preflightCode('NOT_A_DIRECTORY'));
    const disposition = await diagnoseUnsupportedLegacyStartup({
      dataDir: link,
      declaredVersion: '0.11.0',
    });
    assert.equal(disposition.code, 'NOT_A_DIRECTORY');
    const before = await snapshot(real);
    await assert.rejects(new PersistentEventStore(link).init(), signatureRefusal);
    await assertUnchanged(real, before, 'startup through directory symlink');
    await assertNoMarker(real);
  } finally {
    await rm(link, { force: true });
    await rm(real, { recursive: true, force: true });
  }

  await withHome(async home => {
    await mkdir(path.join(home, 'triggers.jsonl'));
    await assert.rejects(inspectLegacyJsonlStore(home, DECLARED),
      preflightCode('UNRECOGNIZED_OR_NONREGULAR_STORE_ENTRY'));
    await diagnoseWithoutMutation(home);
    await refuseStartupWithoutMarker(home);
  });
});

test('paused staging refuses a non-writable parent and a symlink target without touching source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-fuzz-stage-'));
  const source = path.join(root, 'source');
  const parent = path.join(root, 'ro-parent');
  try {
    await mkdir(source);
    await mkdir(parent);
    await writeFile(path.join(source, 'triggers.jsonl'), row(watcher('stage-watch')));
    await writeFile(path.join(source, 'trigger-states.jsonl'), row({
      triggerId: 'stage-watch', version: '1', status: 'active',
      owner: { type: 'owner', principal_id: 'legacy-owner' },
    }));
    const report = await inspectLegacyJsonlStore(source, DECLARED);
    const before = await snapshot(source);
    await chmod(parent, 0o555);
    await assert.rejects(
      stageLegacyWatchesPaused({
        sourceDir: source,
        targetDir: path.join(parent, 'candidate'),
        declaredVersion: '0.11.0',
        expectedSourceSnapshotSha256: report.sourceSnapshotSha256,
        authorizeReset: async request => ({
          ...request,
          approvalId: 'fuzz-reset',
          acceptsHistoricalLoss: true,
          acceptsDowntime: true,
          backupVerifiedByHost: true,
        }),
        authorizeWatch: async () => ({
          owner: { type: 'owner', principal_id: 'new-owner' },
          actor: { type: 'agent', principal_id: 'host-recovery' },
        }),
      }),
      error => error?.code === 'EACCES',
    );
    await chmod(parent, 0o700);
    await assertUnchanged(source, before, 'staging onto read-only parent');
    await assert.rejects(readdir(path.join(parent, 'candidate')), { code: 'ENOENT' });

    const realTarget = path.join(root, 'real-target');
    const linkTarget = path.join(root, 'candidate-link');
    await mkdir(realTarget);
    await writeFile(path.join(realTarget, 'keep.txt'), 'do-not-touch');
    await symlink(realTarget, linkTarget);
    await assert.rejects(
      stageLegacyWatchesPaused({
        sourceDir: source,
        targetDir: linkTarget,
        declaredVersion: '0.11.0',
        expectedSourceSnapshotSha256: report.sourceSnapshotSha256,
        authorizeReset: async request => ({
          ...request,
          approvalId: 'fuzz-reset',
          acceptsHistoricalLoss: true,
          acceptsDowntime: true,
          backupVerifiedByHost: true,
        }),
        authorizeWatch: async () => ({
          owner: { type: 'owner', principal_id: 'new-owner' },
          actor: { type: 'agent', principal_id: 'host-recovery' },
        }),
      }),
      error => error?.code === 'EEXIST',
    );
    assert.equal(await readFile(path.join(realTarget, 'keep.txt'), 'utf8'), 'do-not-touch');
    await assertUnchanged(source, before, 'staging onto symlink target');
  } finally {
    await chmod(parent, 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

test('repeated inspectLegacyJsonlStore calls never mutate a populated legacy directory', async () => {
  await withHome(async home => {
    await writeFile(path.join(home, 'triggers.jsonl'), row(watcher('idempotent')));
    await writeFile(path.join(home, 'trigger-states.jsonl'), row({
      triggerId: 'idempotent', version: '1', status: 'paused',
      owner: { type: 'owner', principal_id: 'legacy-owner' },
    }));
    await writeFile(path.join(home, 'wake-deliveries.jsonl'), row({
      wakeId: 'old-wake', status: 'delivered', runtimeReceiptId: 'host-receipt',
    }));
    await writeFile(path.join(home, 'mcp-client-states.jsonl'), row({
      connectionId: 'c', eventName: 'fixture.changed', cursor: 'opaque',
    }));
    await writeFile(path.join(home, 'mcp-events.jsonl'), row({
      sequence: 1, serverId: 'fixture', subscriptionId: null,
      event: {
        eventId: 'evt-1', name: 'fixture.changed',
        timestamp: '2026-10-07T10:00:00.000Z', data: { v: 1 },
      },
    }));
    const scope = 'tenant:fuzz';
    const scoped = path.join(home, 'scopes', Buffer.from(scope).toString('base64url'));
    await mkdir(scoped, { recursive: true });
    await writeFile(path.join(scoped, 'audit.jsonl'), row({ fixture: true }));

    const report = await inspectRepeatedly(home, 5);
    assert.equal(report.scopeCount, 2);
    await diagnoseWithoutMutation(home);
    await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
    await assertNoMarker(home);
    await inspectRepeatedly(home, 2);
  });
});

test('deterministic adversarial byte suffixes never become a silent empty inventory', async () => {
  const random = mulberry32(0x0110f00d);
  const prefixes = [
    row({ triggerId: 'seed', version: '1' }),
    '{"triggerId":"seed","version":"1"}',
    '',
  ];
  for (let round = 0; round < 24; round += 1) {
    await withHome(async home => {
      const prefix = prefixes[round % prefixes.length];
      const suffixLength = 1 + Math.floor(random() * 24);
      const suffix = Buffer.alloc(suffixLength);
      for (let i = 0; i < suffixLength; i += 1) {
        suffix[i] = Math.floor(random() * 256);
      }
      const bytes = Buffer.concat([Buffer.from(prefix), suffix]);
      await writeFile(path.join(home, 'triggers.jsonl'), bytes);
      const before = await snapshot(home);
      let inspected = false;
      try {
        const report = await inspectLegacyJsonlStore(home, DECLARED);
        inspected = true;
        assert.equal(report.sourceReadOnly, true);
        assert.equal(report.migrationPerformed, false);
        // A suffix that happens to be JSON whitespace can leave a valid row.
        // Any inventoried watch is still blocked legacy state.
        if (report.scopes[0].counts.totalWatches > 0) {
          await assert.rejects(new PersistentEventStore(home).init(), signatureRefusal);
          await assertNoMarker(home);
        }
      } catch (error) {
        assert.equal(error instanceof LegacyJsonlPreflightError, true);
        assert.equal(typeof error.code, 'string');
      }
      await assertUnchanged(home, before, 'fuzz inspect round ' + round);
      const disposition = await diagnoseWithoutMutation(home);
      assert.equal(disposition.safeToResumeOrDeploy, false);
      if (!inspected) {
        const store = new PersistentEventStore(home);
        try {
          await store.init();
          await store.close();
          // Empty-line-only files can be ignored by the live reader. Any
          // successful init still must not rewrite the adversarial bytes.
          const after = await snapshot(home);
          const triggerAfter = after.find(entry => entry.path === 'triggers.jsonl');
          const triggerBefore = before.find(entry => entry.path === 'triggers.jsonl');
          assert.equal(triggerAfter.sha256, triggerBefore.sha256);
        } catch {
          await assertNoMarker(home);
          await assertUnchanged(home, before, 'fuzz startup refusal round ' + round);
        }
      }
    });
  }
});
