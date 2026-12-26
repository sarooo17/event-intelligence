// S4: packaged CLI 'mcp-event-intelligence recovery'.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  STAGING_OWNER_MARKER,
  STAGING_OWNER_SCHEMA,
} from '../scripts/lib/v011-staging-candidate.mjs';

const ROOT = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const BIN = path.join(ROOT, 'bin/mcp-event-intelligence.mjs');

const row = value => JSON.stringify(value) + '\n';

const watcher = (id, event = 'fixture.changed') => ({
  triggerId: id,
  version: '1',
  conditionOnly: true,
  clauses: [{ id: 'a', event, serverId: 'fixture', where: [], arguments: {} }],
  pattern: { version: '2', root: { kind: 'event', ref: 'a' } },
  withinMs: 60000,
});

const delivery = (wakeId, status, runtimeReceiptId, extra = {}) => ({
  wakeId,
  matchId: 'match-' + wakeId,
  triggerId: 'test-watch',
  triggerVersion: '1',
  runtime: 'fixture-runtime',
  status,
  ...(runtimeReceiptId ? { runtimeReceiptId } : {}),
  ...extra,
});

async function withTempRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-s4-recovery-cli-'));
  try { return await run(root); }
  finally { await rm(root, { recursive: true, force: true }); }
}

async function writeLegacyHome(dir, { deliveries = [], extraFiles = {} } = {}) {
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'triggers.jsonl'), row(watcher('test-watch')));
  await writeFile(path.join(dir, 'trigger-states.jsonl'), row({
    triggerId: 'test-watch', version: '1', status: 'active',
    owner: { type: 'owner', principal_id: 'legacy-owner', tenant_id: 'synthetic' },
  }));
  if (deliveries.length) {
    await writeFile(path.join(dir, 'wake-deliveries.jsonl'), deliveries.map(row).join(''));
  }
  for (const [name, content] of Object.entries(extraFiles)) {
    await writeFile(path.join(dir, name), content);
  }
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

function cli(...args) {
  const r = spawnSync(process.execPath, [BIN, 'recovery', ...args], {
    encoding: 'utf8', timeout: 60000,
  });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* testo non JSON */ }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

const ownerMarker = digest => JSON.stringify({
  schema: STAGING_OWNER_SCHEMA, sourceVersionDeclared: '0.11.0',
  sourceSnapshotSha256: digest, createdAt: '2026-12-24T13:00:00.000Z', pid: 1,
}) + '\n';

test('S4-00 packaged recovery CLI is present and does not start the HTTP service', () => {
  const r = spawnSync(process.execPath, [BIN, 'recovery'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /recovery preflight/);
  assert.equal(r.stdout.includes('MCP-native complex event processing'), false);
});

test('S4-01 preflight read-only: report JSON, exit 2, byte sorgente invariati', async () => {
  await withTempRoot(async root => {
    const dir = await writeLegacyHome(path.join(root, 'source'), {
      deliveries: [delivery('w1', 'delivered', 'receipt-a')],
    });
    const before = await snapshotTree(dir);
    const r = cli('preflight', '--dir', dir, '--source-version', '0.11.0', '--json');
    assert.equal(r.code, 2);
    assert.equal(r.json.schema, 'ei-legacy-jsonl-preflight.v1');
    assert.equal(r.json.status, 'blocked');
    assert.equal(r.json.scopes[0].counts.conflictingDeliveredReceipts, 0);
    assert.deepEqual(await snapshotTree(dir), before);
  });
});

test('S4-02 receipts: conflitto runtimeReceiptId visibile, exit 2', async () => {
  await withTempRoot(async root => {
    const dir = await writeLegacyHome(path.join(root, 'source'), {
      deliveries: [delivery('w1', 'delivered', 'receipt-a'), delivery('w1', 'delivered', 'receipt-b')],
    });
    const r = cli('receipts', '--dir', dir, '--source-version', '0.11.0', '--json');
    assert.equal(r.code, 2);
    assert.equal(r.json.schema, 'ei-legacy-wake-receipt-history.v1');
    assert.equal(r.json.scopes[0].counts.conflictingDeliveredReceipts, 1);
  });
});

test('S4-03 diagnose: disposizione ABORT_AND_KEEP_OLD_RUNTIME, exit 2', async () => {
  await withTempRoot(async root => {
    const dir = await writeLegacyHome(path.join(root, 'source'));
    const r = cli('diagnose', '--dir', dir, '--source-version', '0.11.0', '--json');
    assert.equal(r.code, 2);
    assert.equal(r.json.action, 'ABORT_AND_KEEP_OLD_RUNTIME');
    assert.equal(r.json.safeToResumeOrDeploy, false);
  });
});

test('S4-04 file malformato: rifiuto JSON senza stack né payload, exit 2', async () => {
  await withTempRoot(async root => {
    const dir = await writeLegacyHome(path.join(root, 'source'), {
      extraFiles: { 'wake-deliveries.jsonl': '{broken\n' },
    });
    const r = cli('preflight', '--dir', dir, '--source-version', '0.11.0', '--json');
    assert.equal(r.code, 2);
    assert.equal(r.json.status, 'refused');
    assert.equal(r.json.errorCode, 'INVALID_JSONL_RECORD');
    assert.equal(r.stdout.includes('    at '), false);
  });
});

test('S4-05 argomenti non validi: exit 2 e usage su stderr', () => {
  for (const args of [
    ['preflight'],
    ['preflight', '--dir'],
    ['preflight', '--dir', '/x', '--source-version'],
    ['preflight', '--dir', '/x', '--dir', '/y', '--source-version', '0.11.0'],
    ['preflight', '--dir', '/x', '--source-version', '0.11.0', '--write'],
    ['preflight', 'positional', '--dir', '/x', '--source-version', '0.11.0'],
    ['stage', '--dir', '/x'],
    ['candidate', 'delete', '--target', '/x'],
  ]) {
    const r = cli(...args);
    assert.equal(r.code, 2, args.join(' '));
    assert.ok(r.stderr.length > 0, args.join(' '));
  }
});

test('S4-06 help: exit 0 con --help, exit 2 senza sottocomando', () => {
  const help = cli('--help');
  assert.equal(help.code, 0);
  assert.match(help.stdout, /recovery preflight/);
  assert.equal(cli().code, 2);
});

test('S4-07 candidate inspect: exit 0, stati corretti, nessuna modifica', async () => {
  await withTempRoot(async root => {
    const missing = cli('candidate', 'inspect', '--target', path.join(root, 'none'), '--json');
    assert.equal(missing.code, 0);
    assert.equal(missing.json.state, 'absent');

    const foreign = path.join(root, 'foreign');
    await mkdir(foreign);
    await writeFile(path.join(foreign, 'keep.txt'), 'keep');
    const before = await snapshotTree(root);
    const f = cli('candidate', 'inspect', '--target', foreign, '--json');
    assert.equal(f.code, 0);
    assert.equal(f.json.state, 'foreign');
    assert.deepEqual(await snapshotTree(root), before);
  });
});

test('S4-08 candidate discard senza --yes: rifiuto, exit 2, nulla rimosso', async () => {
  await withTempRoot(async root => {
    const target = path.join(root, 'candidate');
    const digest = 'a'.repeat(64);
    await mkdir(target);
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker(digest));
    const r = cli('candidate', 'discard', '--target', target, '--expect-snapshot', digest, '--json');
    assert.equal(r.code, 2);
    assert.equal(r.json.errorCode, 'EXPLICIT_YES_REQUIRED');
    assert.equal(r.json.candidateState, 'incomplete-owned');
    assert.deepEqual(await readdir(target), [STAGING_OWNER_MARKER]);
  });
});

test('S4-09 candidate discard con --yes: rimuove solo incomplete-owned, exit 0, ripetizione idempotente', async () => {
  await withTempRoot(async root => {
    const target = path.join(root, 'candidate');
    const digest = 'a'.repeat(64);
    await mkdir(target);
    await writeFile(path.join(target, STAGING_OWNER_MARKER), ownerMarker(digest));
    const r = cli('candidate', 'discard', '--target', target, '--expect-snapshot', digest, '--yes', '--json');
    assert.equal(r.code, 0);
    assert.equal(r.json.removed, true);
    const again = cli('candidate', 'discard', '--target', target, '--expect-snapshot', digest, '--yes', '--json');
    assert.equal(again.code, 0);
    assert.equal(again.json.removed, false);
  });
});

test('S4-10 candidate discard con --yes su foreign o snapshot diverso: rifiuto, exit 2', async () => {
  await withTempRoot(async root => {
    const foreign = path.join(root, 'foreign');
    await mkdir(foreign);
    await writeFile(path.join(foreign, 'keep.txt'), 'keep');
    const f = cli('candidate', 'discard', '--target', foreign, '--expect-snapshot', 'a'.repeat(64), '--yes', '--json');
    assert.equal(f.code, 2);
    assert.equal(f.json.errorCode, 'STAGING_CANDIDATE_NOT_DISCARDABLE');
    assert.equal(await readFile(path.join(foreign, 'keep.txt'), 'utf8'), 'keep');

    const owned = path.join(root, 'owned');
    await mkdir(owned);
    await writeFile(path.join(owned, STAGING_OWNER_MARKER), ownerMarker('a'.repeat(64)));
    const m = cli('candidate', 'discard', '--target', owned, '--expect-snapshot', 'b'.repeat(64), '--yes', '--json');
    assert.equal(m.code, 2);
    assert.equal(m.json.errorCode, 'STAGING_CANDIDATE_SNAPSHOT_MISMATCH');
    assert.deepEqual(await readdir(owned), [STAGING_OWNER_MARKER]);
  });
});

test('S4-11 il bin intercetta recovery prima del fallback al servizio HTTP', async () => {
  const bin = await readFile(path.join(ROOT, 'bin/mcp-event-intelligence.mjs'), 'utf8');
  const recoveryIdx = bin.indexOf("args[0] === 'recovery'");
  const fallbackIdx = bin.lastIndexOf("await import('../scripts/service.mjs')");
  assert.ok(fallbackIdx > 0);
  assert.ok(recoveryIdx > 0 && recoveryIdx < fallbackIdx);
  const unknown = spawnSync(process.execPath, [BIN, 'recovery'], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(unknown.status, 2);
  assert.equal(unknown.stdout.includes('listening'), false);
});

test('S4-12 comandi esistenti del bin invariati: --version e doctor --json', () => {
  const version = spawnSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' });
  assert.equal(version.status, 0);
  assert.equal(version.stdout.trim(), '1.1.1');
  const doctor = spawnSync(process.execPath, [BIN, 'doctor', '--json'], {
    encoding: 'utf8', timeout: 60000,
  });
  assert.ok([0, 1].includes(doctor.status));
  assert.doesNotThrow(() => JSON.parse(doctor.stdout));
});
