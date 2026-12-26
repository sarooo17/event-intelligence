// S2: interrupted paused-recovery staging, ownership marker, inspect and discard.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PersistentEventStore } from '../scripts/lib/persistent-event-store.mjs';
import { inspectLegacyJsonlStore } from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';
import { stageLegacyWatchesPaused } from '../scripts/lib/v011-jsonl-paused-recovery.mjs';
import {
  inspectLegacyStagingCandidate,
  discardIncompleteLegacyStagingCandidate,
  describeExistingStagingTarget,
  STAGING_OWNER_MARKER,
  STAGING_OWNER_SCHEMA,
  QUARANTINE_MANIFEST,
} from '../scripts/lib/v011-staging-candidate.mjs';

const row = value => JSON.stringify(value) + '\n';
const code = wanted => error => error?.code === wanted;

const watcher = (id, event = 'fixture.changed') => ({
  triggerId: id,
  version: '1',
  conditionOnly: true,
  clauses: [{ id: 'a', event, serverId: 'fixture', where: [], arguments: {} }],
  pattern: { version: '2', root: { kind: 'event', ref: 'a' } },
  withinMs: 60000,
});

async function withTempRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-v120-s2-'));
  try { return await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function writeLegacyHome(dir) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'triggers.jsonl'), row(watcher('test-watch')));
  await writeFile(path.join(dir, 'trigger-states.jsonl'), row({
    triggerId: 'test-watch', version: '1', status: 'active',
    owner: { type: 'owner', principal_id: 'legacy-owner', tenant_id: 'synthetic' },
  }));
  return dir;
}

async function snapshotTree(dir) {
  const out = {};
  async function walk(current, rel) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const r = path.join(rel, entry.name);
      if (entry.isDirectory()) await walk(full, r);
      else if (entry.isSymbolicLink()) out[r] = 'symlink';
      else out[r] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  const st = await lstat(dir).catch(() => null);
  if (st) await walk(dir, '');
  return out;
}

const approveReset = async request => ({
  ...request,
  approvalId: 'fixture-reset-approval',
  acceptsHistoricalLoss: true,
  acceptsDowntime: true,
  backupVerifiedByHost: true,
});
const approveWatch = async () => ({
  owner: { type: 'owner', principal_id: 'reapproved-owner', tenant_id: 'synthetic' },
  actor: { type: 'agent', principal_id: 'host-recovery', tenant_id: 'synthetic' },
});

async function setup(root) {
  const source = await writeLegacyHome(path.join(root, 'source'));
  const target = path.join(root, 'candidate');
  const digest = (await inspectLegacyJsonlStore(source, { declaredVersion: '0.11.0' })).sourceSnapshotSha256;
  const stage = () => stageLegacyWatchesPaused({
    sourceDir: source, targetDir: target,
    expectedSourceSnapshotSha256: digest, declaredVersion: '0.11.0',
    authorizeReset: approveReset, authorizeWatch: approveWatch,
  });
  return { source, target, digest, stage };
}

const ownerMarker = digest => JSON.stringify({
  schema: STAGING_OWNER_SCHEMA,
  sourceVersionDeclared: '0.11.0',
  sourceSnapshotSha256: digest,
  createdAt: '2026-12-24T13:00:00.000Z',
  pid: 1,
}) + '\n';

test('S2-01 staging completo: candidato con marker classificato complete-owned', async () => {
  await withTempRoot(async root => {
    const { target, stage } = await setup(root);
    const manifest = await stage();
    assert.equal(manifest.safeToResumeOrDeploy, false);
    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'complete-owned');
    assert.equal(report.safeToDelete, false);
    assert.ok((await readdir(target)).includes(STAGING_OWNER_MARKER));
  });
});

test('S2-02 directory candidata residua blocca il retry con STAGING_TARGET_EXISTS', async () => {
  await withTempRoot(async root => {
    const { source, target, stage } = await setup(root);
    const before = await snapshotTree(source);
    await mkdir(target, { mode: 0o700 }); // come dopo SIGKILL subito dopo mkdir
    await assert.rejects(stage(), error =>
      error?.code === 'STAGING_TARGET_EXISTS' && error?.state === 'foreign');
    const mapped = await describeExistingStagingTarget(target, { code: 'EEXIST' });
    assert.equal(mapped.code, 'STAGING_TARGET_EXISTS');
    assert.equal(mapped.state, 'foreign', 'residuo senza marker: conservativamente foreign');
    assert.deepEqual(await snapshotTree(source), before);
  });
});

test('S2-03 SIGKILL reale in un processo figlio dopo mkdir lascia un residuo; inspect non lo modifica', async () => {
  await withTempRoot(async root => {
    const target = path.join(root, 'candidate');
    const child = spawn(process.execPath, ['-e',
      'const fs=require("node:fs");fs.mkdirSync(process.argv[1],{mode:0o700});process.kill(process.pid,"SIGKILL");',
      target,
    ], { stdio: 'ignore' });
    const signal = await new Promise(resolve => child.once('exit', (_c, s) => resolve(s)));
    assert.equal(signal, 'SIGKILL');
    const before = await snapshotTree(root);
    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'foreign');
    assert.deepEqual(await readdir(target), []);
    assert.deepEqual(await snapshotTree(root), before);
  });
});

test('S2-04 SIGKILL reale dopo mkdir + marker: incomplete-owned, discard, retry riesce', async () => {
  await withTempRoot(async root => {
    const { source, target, digest, stage } = await setup(root);
    const before = await snapshotTree(source);
    const child = spawn(process.execPath, ['-e',
      'const fs=require("node:fs");fs.mkdirSync(process.argv[1],{mode:0o700});fs.writeFileSync(process.argv[1]+"/"+process.argv[2],process.argv[3],{mode:0o600});process.kill(process.pid,"SIGKILL");',
      target, STAGING_OWNER_MARKER, ownerMarker(digest),
    ], { stdio: 'ignore' });
    const signal = await new Promise(resolve => child.once('exit', (_c, s) => resolve(s)));
    assert.equal(signal, 'SIGKILL');

    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'incomplete-owned');
    assert.equal(report.safeToDelete, true);
    await assert.rejects(stage(), error =>
      error?.code === 'STAGING_TARGET_EXISTS' && error?.state === 'incomplete-owned');

    const removed = await discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: digest, sourceDir: source,
    });
    assert.deepEqual(removed, { removed: true, state: 'absent' });
    const manifest = await stage();
    assert.equal(manifest.stagedWatches, 1);
    assert.deepEqual(await snapshotTree(source), before);
  });
});

test('S2-05 candidato parziale con marker (interrotto dopo stato paused) e incomplete-owned', async () => {
  await withTempRoot(async root => {
    const { target, digest } = await setup(root);
    await mkdir(target);
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker(digest));
    await writeFile(path.join(target, 'trigger-states.jsonl'), '');
    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'incomplete-owned');
  });
});

test('S2-06 candidato completo con marker e manifest: complete-owned, discard rifiutato', async () => {
  await withTempRoot(async root => {
    const { target, digest, stage } = await setup(root);
    await stage();
    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'complete-owned');
    assert.equal(report.safeToDelete, false);
    const before = await snapshotTree(target);
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: digest,
    }), code('STAGING_CANDIDATE_NOT_DISCARDABLE'));
    assert.deepEqual(await snapshotTree(target), before);
  });
});

test('S2-07 directory estranea con dati: foreign, mai rimossa', async () => {
  await withTempRoot(async root => {
    const target = path.join(root, 'candidate');
    await mkdir(target);
    await writeFile(path.join(target, 'keep.txt'), 'do not touch');
    const report = await inspectLegacyStagingCandidate({ targetDir: target });
    assert.equal(report.state, 'foreign');
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: 'a'.repeat(64),
    }), code('STAGING_CANDIDATE_NOT_DISCARDABLE'));
    assert.equal(await readFile(path.join(target, 'keep.txt'), 'utf8'), 'do not touch');
  });
});

test('S2-08 marker malformato o con schema diverso: foreign', async () => {
  for (const content of ['{broken', JSON.stringify({ schema: 'other', sourceSnapshotSha256: 'a'.repeat(64), sourceVersionDeclared: '0.11.0' })]) {
    await withTempRoot(async root => {
      const target = path.join(root, 'candidate');
      await mkdir(target);
      await writeFile(path.join(target, STAGING_OWNER_MARKER), content);
      assert.equal((await inspectLegacyStagingCandidate({ targetDir: target })).state, 'foreign');
    });
  }
});

test('S2-09 marker symlink non seguito: foreign', async () => {
  await withTempRoot(async root => {
    const { target, digest } = await setup(root);
    const outside = path.join(root, 'outside.json');
    await writeFile(outside, ownerMarker(digest));
    await mkdir(target);
    await symlink(outside, path.join(target, STAGING_OWNER_MARKER));
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: target })).state, 'foreign');
  });
});

test('S2-10 target che e un file o un symlink: foreign', async () => {
  await withTempRoot(async root => {
    const file = path.join(root, 'file');
    await writeFile(file, 'x');
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: file })).state, 'foreign');
    const real = path.join(root, 'real');
    await mkdir(real);
    const link = path.join(root, 'link');
    await symlink(real, link);
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: link })).state, 'foreign');
  });
});

test('S2-11 snapshot diverso: discard rifiutato e candidato intatto', async () => {
  await withTempRoot(async root => {
    const { target, digest } = await setup(root);
    await mkdir(target);
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker(digest));
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: 'b'.repeat(64),
    }), code('STAGING_CANDIDATE_SNAPSHOT_MISMATCH'));
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: 'not-a-digest',
    }), code('SOURCE_SNAPSHOT_DIGEST_REQUIRED'));
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: target })).state, 'incomplete-owned');
  });
});

test('S2-12 fuori scope: discard non puo toccare il sorgente o una sua sottodirectory', async () => {
  await withTempRoot(async root => {
    const { source, digest } = await setup(root);
    await writeFile(path.join(source, STAGING_OWNER_MARKER), ownerMarker(digest));
    const inner = path.join(source, 'inner');
    await mkdir(inner);
    await writeFile(path.join(inner, STAGING_OWNER_MARKER), ownerMarker(digest));
    const before = await snapshotTree(source);
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: source, expectedSourceSnapshotSha256: digest, sourceDir: source,
    }), code('SOURCE_TARGET_OVERLAP'));
    await assert.rejects(discardIncompleteLegacyStagingCandidate({
      targetDir: inner, expectedSourceSnapshotSha256: digest, sourceDir: source,
    }), code('SOURCE_TARGET_OVERLAP'));
    assert.deepEqual(await snapshotTree(source), before);
  });
});

test('S2-13 target assente: inspect absent, discard idempotente', async () => {
  await withTempRoot(async root => {
    const target = path.join(root, 'missing');
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: target })).state, 'absent');
    assert.deepEqual(await discardIncompleteLegacyStagingCandidate({
      targetDir: target, expectedSourceSnapshotSha256: 'c'.repeat(64),
    }), { removed: false, state: 'absent' });
  });
});

test('S2-14 discard ripetuto e idempotente', async () => {
  await withTempRoot(async root => {
    const { target, digest } = await setup(root);
    await mkdir(target);
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker(digest));
    assert.equal((await discardIncompleteLegacyStagingCandidate({ targetDir: target, expectedSourceSnapshotSha256: digest })).removed, true);
    assert.equal((await discardIncompleteLegacyStagingCandidate({ targetDir: target, expectedSourceSnapshotSha256: digest })).removed, false);
  });
});

test('S2-15 manifest presente ma incoerente con il marker: foreign', async () => {
  await withTempRoot(async root => {
    const { target, digest, stage } = await setup(root);
    await stage();
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker('d'.repeat(64)));
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: target })).state, 'foreign');
    assert.ok((await readdir(target)).includes(QUARANTINE_MANIFEST));
    assert.notEqual(digest, 'd'.repeat(64));
  });
});

test('S2-16 il marker nascosto non altera l apertura di uno store v1 candidato', async () => {
  await withTempRoot(async root => {
    const { target, stage } = await setup(root);
    await stage();
    const store = new PersistentEventStore(target);
    await store.init();
    assert.equal(store.listTriggers().length, 1);
    assert.equal(store.getTriggerState('test-watch', '1').status, 'paused');
    await store.close();
  });
});

test('S2-17 ownership marker integrato: retry, foreign intatta, staging riapribile', async () => {
  await withTempRoot(async root => {
    const source = await writeLegacyHome(path.join(root, 'source'));
    const digest = (await inspectLegacyJsonlStore(source, { declaredVersion: '0.11.0' })).sourceSnapshotSha256;
    const opts = targetDir => ({
      sourceDir: source, targetDir, expectedSourceSnapshotSha256: digest,
      declaredVersion: '0.11.0', authorizeReset: approveReset, authorizeWatch: approveWatch,
    });

    // Residuo con marker (SIGKILL simulato) -> STAGING_TARGET_EXISTS incomplete-owned.
    const stale = path.join(root, 'stale');
    await mkdir(stale);
    await writeFile(path.join(stale, STAGING_OWNER_MARKER), ownerMarker(digest));
    await assert.rejects(stageLegacyWatchesPaused(opts(stale)), error =>
      error?.code === 'STAGING_TARGET_EXISTS' && error?.state === 'incomplete-owned');

    // Directory estranea -> STAGING_TARGET_EXISTS foreign, contenuto intatto.
    const foreign = path.join(root, 'foreign');
    await mkdir(foreign);
    await writeFile(path.join(foreign, 'keep.txt'), 'keep');
    await assert.rejects(stageLegacyWatchesPaused(opts(foreign)), error =>
      error?.code === 'STAGING_TARGET_EXISTS' && error?.state === 'foreign');
    assert.equal(await readFile(path.join(foreign, 'keep.txt'), 'utf8'), 'keep');

    // Staging normale: marker scritto, candidato complete-owned, store riapribile.
    const ok = path.join(root, 'ok');
    const manifest = await stageLegacyWatchesPaused(opts(ok));
    assert.equal(manifest.stagedWatches, 1);
    assert.ok((await readdir(ok)).includes(STAGING_OWNER_MARKER));
    assert.equal((await inspectLegacyStagingCandidate({ targetDir: ok })).state, 'complete-owned');
    const store = new PersistentEventStore(ok);
    await store.init();
    assert.equal(store.getTriggerState('test-watch', '1').status, 'paused');
    await store.close();

    // Snapshot cambiato durante authorizeWatch: rifiuto prima di mkdir, nessun residuo.
    const refused = path.join(root, 'refused');
    let calls = 0;
    await assert.rejects(stageLegacyWatchesPaused({
      ...opts(refused),
      authorizeWatch: async request => {
        calls++;
        await appendFile(path.join(source, 'audit.jsonl'), '');
        return approveWatch(request);
      },
    }), error => error?.code === 'SOURCE_SNAPSHOT_CHANGED');
    assert.ok(calls >= 1);
    await assert.rejects(readdir(refused), { code: 'ENOENT' });
  });
});
