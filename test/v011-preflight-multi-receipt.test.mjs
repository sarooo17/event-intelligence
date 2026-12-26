import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  appendFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  inspectLegacyJsonlStore,
  listLegacyWakeReceiptHistory,
  hasConflictingDeliveredReceipts,
  LegacyJsonlPreflightError,
} from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';
import { stageLegacyWatchesPaused } from '../scripts/lib/v011-jsonl-paused-recovery.mjs';

const version = { declaredVersion: '0.11.0' };
const code = wanted => error =>
  error instanceof LegacyJsonlPreflightError && error.code === wanted;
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

async function withTempRoot(run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-multi-receipt-'));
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

async function home(root, deliveries, extraFiles) {
  return writeLegacyHome(path.join(root, 'source'), { deliveries, extraFiles });
}

test('S1-01 baseline: simple deliveries, no conflict', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'pending'),
      delivery('w1', 'claimed'),
      delivery('w2', 'delivered', 'receipt-a'),
    ]);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    const scope = history.scopes[0];
    assert.equal(scope.counts.deliveryHistoryRows, 3);
    assert.equal(scope.counts.distinctWakeIds, 2);
    assert.equal(scope.counts.distinctDeliveredReceipts, 1);
    assert.equal(scope.counts.conflictingDeliveredReceipts, 0);
    assert.equal(hasConflictingDeliveredReceipts(history), false);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.scopes[0].counts.deliveryHistoryRows, 3);
    assert.equal(inventory.scopes[0].counts.conflictingDeliveredReceipts, 0);
    assert.equal(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'), false);
  });
});

test('S1-02 two different delivered receipts on the same wakeId stay last-write-wins and report a conflict', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-b'),
    ]);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.scopes[0].counts.deliveredReceipts, 1, 'existing last-write-wins field unchanged');
    assert.equal(inventory.scopes[0].counts.latestDeliveries, 1);
    assert.equal(inventory.scopes[0].counts.invalidDeliveredReceipts, 0);
    assert.equal(inventory.scopes[0].counts.conflictingDeliveredReceipts, 1);
    assert.equal(inventory.scopes[0].counts.distinctDeliveredReceipts, 2);
    assert.ok(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'));
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.deepEqual(history.scopes[0].wakes[0].deliveredReceiptIds, ['receipt-a', 'receipt-b']);
    assert.equal(hasConflictingDeliveredReceipts(history), true);
  });
});

test('S1-03 conflict remains visible when the last row is not delivered', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-b'),
      delivery('w1', 'dead_letter'),
    ]);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.scopes[0].counts.deliveredReceipts, 0);
    assert.equal(inventory.scopes[0].counts.conflictingDeliveredReceipts, 1);
    assert.ok(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'));
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(history.scopes[0].wakes[0].conflict, true);
    assert.equal(history.scopes[0].wakes[0].latestStatus, 'dead_letter');
  });
});

test('S1-04 identical repeated receipt is idempotent and not a conflict', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-a'),
    ]);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(history.scopes[0].counts.conflictingDeliveredReceipts, 0);
    assert.equal(history.scopes[0].counts.distinctDeliveredReceipts, 1);
    assert.equal(history.scopes[0].counts.deliveryHistoryRows, 2);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'), false);
  });
});

test('S1-05 identity change on the same wakeId is reported as a conflict', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-a', { triggerVersion: '2' }),
    ]);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(history.scopes[0].wakes[0].identityChanged, true);
    assert.equal(history.scopes[0].wakes[0].conflict, true);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.ok(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'));
  });
});

test('S1-06 delivered row without runtimeReceiptId is counted separately and does not invent a conflict', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [delivery('w1', 'delivered')]);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(history.scopes[0].wakes[0].deliveredRowsWithoutReceipt, 1);
    assert.equal(history.scopes[0].wakes[0].conflict, false);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.scopes[0].counts.invalidDeliveredReceipts, 1);
    assert.equal(inventory.scopes[0].counts.conflictingDeliveredReceipts, 0);
  });
});

test('S1-07 malformed files are refused with the same codes as current preflight', async () => {
  const cases = [
    ['{not json\n', 'INVALID_JSONL_RECORD'],
    ['\n', 'INVALID_JSONL_RECORD'],
    ['[1,2]\n', 'INVALID_JSONL_RECORD'],
    [row({ status: 'delivered', runtimeReceiptId: 'r' }), 'INVALID_WAKE_DELIVERY'],
    [row({ wakeId: 'w1', status: 'weird' }), 'INVALID_WAKE_DELIVERY'],
  ];
  for (const [content, expected] of cases) {
    await withTempRoot(async root => {
      const dir = await home(root, [], { 'wake-deliveries.jsonl': content });
      await assert.rejects(inspectLegacyJsonlStore(dir, version), code(expected));
      await assert.rejects(listLegacyWakeReceiptHistory(dir, version), code(expected));
    });
  }
});

test('S1-08 unsupported source version is refused', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, []);
    await assert.rejects(listLegacyWakeReceiptHistory(dir, { declaredVersion: '0.10.0' }),
      code('UNSUPPORTED_SOURCE_VERSION'));
  });
});

test('S1-09 read-only: source bytes stay unchanged and the report has no payload', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-b'),
    ]);
    const before = await snapshotTree(dir);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    await inspectLegacyJsonlStore(dir, version);
    assert.deepEqual(await snapshotTree(dir), before);
    assert.equal(history.sourceReadOnly, true);
    const text = JSON.stringify(history);
    assert.equal(text.includes('fixture.changed'), false);
    assert.equal(text.includes('legacy-owner'), false);
  });
});

test('S1-10 multiple scopes: conflict is attributed to the correct scope', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [delivery('w1', 'delivered', 'receipt-a')]);
    const scoped = path.join(dir, 'scopes', Buffer.from('tenant-b', 'utf8').toString('base64url'));
    await writeLegacyHome(scoped, { deliveries: [
      delivery('w9', 'delivered', 'receipt-x'),
      delivery('w9', 'delivered', 'receipt-y'),
    ] });
    const history = await listLegacyWakeReceiptHistory(dir, version);
    const byScope = Object.fromEntries(
      history.scopes.map(scope => [scope.scope, scope.counts.conflictingDeliveredReceipts]),
    );
    assert.deepEqual(byScope, { default: 0, 'tenant-b': 1 });
    const inventory = await inspectLegacyJsonlStore(dir, version);
    const inventoryByScope = Object.fromEntries(
      inventory.scopes.map(scope => [scope.scope, scope.counts.conflictingDeliveredReceipts]),
    );
    assert.deepEqual(inventoryByScope, { default: 0, 'tenant-b': 1 });
  });
});

test('S1-11 snapshot digest stays identical to current preflight', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [delivery('w1', 'delivered', 'receipt-a')]);
    const inventory = await inspectLegacyJsonlStore(dir, version);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(inventory.sourceSnapshotSha256, history.sourceSnapshotSha256);
  });
});

test('S1-12 staging refuses conflicting delivered receipts', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [
      delivery('w1', 'delivered', 'receipt-a'),
      delivery('w1', 'delivered', 'receipt-b'),
    ]);
    const target = path.join(root, 'candidate');
    const preflight = await inspectLegacyJsonlStore(dir, version);
    const before = await snapshotTree(dir);
    let approvals = 0;
    await assert.rejects(stageLegacyWatchesPaused({
      sourceDir: dir,
      targetDir: target,
      expectedSourceSnapshotSha256: preflight.sourceSnapshotSha256,
      declaredVersion: '0.11.0',
      authorizeReset: async request => {
        approvals += 1;
        return approveReset(request);
      },
      authorizeWatch: async () => {
        approvals += 1;
        return approveWatch();
      },
    }), code('CONFLICTING_DELIVERED_RECEIPTS'));
    assert.equal(approvals, 0);
    await assert.rejects(readdir(target), { code: 'ENOENT' });
    assert.deepEqual(await snapshotTree(dir), before);
    const history = await listLegacyWakeReceiptHistory(dir, version);
    assert.equal(hasConflictingDeliveredReceipts(history), true);
  });
});

test('S1-13 append after inventory changes the digest and the conflict is seen', async () => {
  await withTempRoot(async root => {
    const dir = await home(root, [delivery('w1', 'delivered', 'receipt-a')]);
    const before = await listLegacyWakeReceiptHistory(dir, version);
    await appendFile(path.join(dir, 'wake-deliveries.jsonl'), row(delivery('w1', 'delivered', 'receipt-b')));
    const after = await listLegacyWakeReceiptHistory(dir, version);
    assert.notEqual(before.sourceSnapshotSha256, after.sourceSnapshotSha256);
    assert.equal(after.scopes[0].counts.conflictingDeliveredReceipts, 1);
    assert.ok((await readFile(path.join(dir, 'wake-deliveries.jsonl'), 'utf8')).includes('receipt-b'));
    const inventory = await inspectLegacyJsonlStore(dir, version);
    assert.equal(inventory.sourceSnapshotSha256, after.sourceSnapshotSha256);
    assert.ok(inventory.scopes[0].reasons.includes('CONFLICTING_DELIVERED_RECEIPTS'));
  });
});
