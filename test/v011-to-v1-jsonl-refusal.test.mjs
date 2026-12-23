import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { PersistentEventStore as CurrentStore } from '../scripts/lib/persistent-event-store.mjs';
import { inspectLegacyJsonlStore } from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';
import { stageLegacyWatchesPaused } from '../scripts/lib/v011-jsonl-paused-recovery.mjs';

// A REAL published 0.11.0 package is installed into an isolated runner
// directory by the [legacy-upgrade] CI job. This test never operates on an
// owner's Home. No source mutator, migration, marker forgery or live rollout.
const legacyRoot = process.env.EI_V011_PACKAGE_ROOT;

async function snapshot(dir) {
  const files = [];
  async function walk(root, relative = '') {
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = path.join(relative, entry.name);
      if (entry.isDirectory()) {
        await walk(path.join(root, entry.name), rel);
      } else if (entry.isFile()) {
        const bytes = await readFile(path.join(root, entry.name));
        files.push({
          path: rel.replaceAll(path.sep, '/'),
          sha256: createHash('sha256').update(bytes).digest('hex'),
        });
      } else {
        throw new Error('Unexpected non-file entry in isolated fixture');
      }
    }
  }
  await walk(dir);
  return files;
}

test('published 0.11.0 populated JSONL watch+receipt cannot be silently opened as 1.0.0', {
  skip: !legacyRoot && 'Requires exact old npm package in isolated legacy-upgrade CI',
}, async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-to-v1-proof-'));
  const original = path.join(temporary, 'v011-original');
  const clone = path.join(temporary, 'v1-candidate-clone');
  try {
    const published = JSON.parse(
      await readFile(path.join(legacyRoot, 'package.json'), 'utf8'),
    );
    assert.equal(published.name, 'mcp-event-intelligence');
    assert.equal(published.version, '0.11.0');
    const { PersistentEventStore: LegacyStore } = await import(pathToFileURL(
      path.join(legacyRoot, 'scripts/lib/persistent-event-store.mjs'),
    ).href);

    const old = new LegacyStore(original);
    await old.init();
    const watch = {
      triggerId: 'synthetic-legacy-watch',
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
      target: { runtime: 'muffin', kind: 'task', id: 'legacy-owner-turn' },
    };
    await old.putTrigger(watch);
    await old.setTriggerState('synthetic-legacy-watch', '1', 'active', {
      type: 'agent', principal_id: 'synthetic-owner',
    }, {
      owner: { type: 'owner', principal_id: 'synthetic-owner', tenant_id: 'fixture' },
      connectionIds: ['fixture-connection'],
    });

    // Use the OLD published store's own durable receipt lifecycle, not a
    // handwritten JSON row or an in-memory observer.
    await old.ensureWakeDelivery({
      wakeId: 'synthetic-old-wake',
      triggerId: 'synthetic-legacy-watch',
      triggerVersion: '1',
      matchId: 'synthetic-old-match',
      runtime: 'muffin',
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

    // A real old binary can cold-reopen both the watch and durable receipt.
    const oldReopened = new LegacyStore(original);
    await oldReopened.init();
    assert.equal(oldReopened.listTriggers().length, 1);
    assert.equal(
      oldReopened.getWakeDelivery('synthetic-old-wake')?.runtimeReceiptId,
      'synthetic-prior-host-receipt',
    );
    assert.equal(oldReopened.getWakeDelivery('synthetic-old-wake')?.status, 'delivered');
    await oldReopened.close();

    const preflight = await inspectLegacyJsonlStore(original, {
      declaredVersion: '0.11.0',
    });
    assert.equal(preflight.status, 'blocked');
    assert.equal(preflight.migrationPerformed, false);
    assert.equal(preflight.sourceReadOnly, true);
    assert.equal(preflight.scopes[0].counts.totalWatches, 1);
    assert.equal(preflight.scopes[0].counts.activeOrPausedWatches, 1);
    assert.equal(preflight.scopes[0].counts.v1SchemaCompatibleWatches, 1);
    assert.equal(preflight.scopes[0].counts.deliveredReceipts, 1);
    assert.equal(preflight.scopes[0].counts.inFlightDeliveries, 0);
    assert.ok(preflight.scopes[0].reasons.includes(
      'HOST_RECEIPT_RECONCILIATION_REQUIRED'));

    await cp(original, clone, { recursive: true });
    const before = await snapshot(clone);
    const v1 = new CurrentStore(clone);
    await assert.rejects(v1.init(), error =>
      error?.code === 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE',
    );
    assert.deepEqual(await snapshot(clone), before,
      'v1 cold start must not alter a populated v0.11 clone');

    // Reproducible rollback: the original old binary can still read the copy,
    // including the previous receipt. This is NOT a successful migration.
    const rollback = new LegacyStore(clone);
    await rollback.init();
    assert.equal(rollback.listTriggers().length, 1);
    assert.equal(
      rollback.getWakeDelivery('synthetic-old-wake')?.runtimeReceiptId,
      'synthetic-prior-host-receipt',
    );
    await rollback.close();
    assert.deepEqual(await snapshot(clone), before);

    // Stage a SEPARATE quarantine candidate, not a lossless upgrade or
    // authorized cutover. Old receipt, source cursor and pattern candidate
    // history deliberately remain only in the original old archive.
    const candidateDir = path.join(temporary, 'v1-quarantine-candidate');
    const archiveBefore = await snapshot(original);
    let approvals = 0;
    const candidate = await stageLegacyWatchesPaused({
      sourceDir: original,
      targetDir: candidateDir,
      declaredVersion: '0.11.0',
      expectedSourceSnapshotSha256: preflight.sourceSnapshotSha256,
      authorizeReset: async request => ({
        ...request, approvalId: 'published-old-package-fixture-reset',
        acceptsHistoricalLoss: true, acceptsDowntime: true, backupVerifiedByHost: true,
      }),
      authorizeWatch: async ({ scopeId, legacyOwner, definition }) => {
        assert.equal(scopeId, 'default');
        assert.equal(legacyOwner?.principal_id, 'synthetic-owner');
        assert.equal(definition.triggerId, 'synthetic-legacy-watch');
        approvals += 1;
        return {
          owner: { type: 'owner', principal_id: 'new-authorized-fixture-owner', tenant_id: 'fixture' },
          actor: { type: 'agent', principal_id: 'fixture-host-recovery', tenant_id: 'fixture' },
        };
      },
    });
    assert.equal(approvals, 1);
    assert.equal(candidate.status, 'quarantined-paused-not-cutover-ready');
    assert.equal(candidate.safeToResumeOrDeploy, false);
    assert.equal(candidate.oldReceiptsImported, false);
    assert.equal(candidate.originalDeliveredReceipts, 1);
    const v1candidate = new CurrentStore(candidateDir);
    await v1candidate.init();
    assert.equal(v1candidate.listTriggers().length, 1);
    assert.equal(v1candidate.getTriggerState('synthetic-legacy-watch', '1').status, 'paused');
    assert.equal(v1candidate.getTriggerState('synthetic-legacy-watch', '1').owner.principal_id,
      'new-authorized-fixture-owner');
    assert.deepEqual(v1candidate.getTriggerState('synthetic-legacy-watch', '1').connectionIds, []);
    assert.equal(v1candidate.getWakeDelivery('synthetic-old-wake'), null);
    await v1candidate.close();
    assert.deepEqual(await snapshot(original), archiveBefore,
      'staging must never alter original legacy files');

    console.log(JSON.stringify({
      schema: 'ei-v011-to-v1-populated-jsonl-refusal.v1',
      publishedLegacyVersion: published.version,
      oldWatchAndDeliveredReceipt: 'verified',
      v1ColdStart: 'refused-as-incompatible',
      oldBinaryRollback: 'verified-with-prior-receipt',
      oldStoreBytesAfterV1Attempt: 'unchanged',
      migrationPerformed: false,
      hostEffectReplayCertified: false,
    }));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('published 0.11.0 cursor/occurrence-only JSONL is refused without mutation', {
  skip: !legacyRoot && 'Requires exact old npm package in isolated legacy-upgrade CI',
}, async () => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'ei-v011-cursor-only-'));
  const original = path.join(temporary, 'v011-cursor-only');
  try {
    const { PersistentEventStore: LegacyStore } = await import(pathToFileURL(
      path.join(legacyRoot, 'scripts/lib/persistent-event-store.mjs'),
    ).href);
    const old = new LegacyStore(original);
    await old.init();
    await old.putMcpClientState({
      connectionId: 'fixture-connection', serverId: 'fixture',
      eventName: 'fixture.changed', arguments: {}, subscriptionId: null,
      deliveryMode: 'poll', cursor: 'legacy-cursor-1',
    });
    await old.appendMcpOccurrence('fixture', {
      eventId: 'evt-1', name: 'fixture.changed',
      timestamp: '2026-10-07T10:00:00.000Z', data: { v: 1 },
    });
    await old.close();

    const before = await snapshot(original);
    await assert.rejects(new CurrentStore(original).init(), error =>
      error?.code === 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE',
    );
    assert.deepEqual(await snapshot(original), before);
    await assert.rejects(readFile(path.join(original, 'pattern-v2-signature-contract.json')),
      { code: 'ENOENT' });

    const rollback = new LegacyStore(original);
    await rollback.init();
    assert.equal(
      rollback.getMcpClientState('fixture-connection', 'fixture.changed')?.cursor,
      'legacy-cursor-1',
    );
    await rollback.close();
    assert.deepEqual(await snapshot(original), before);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test('unmarked event-source, derived-contract, lease and invalid audit files refuse without a marker', async () => {
  const shapes = [
    ['event-sources.jsonl', JSON.stringify({
      sourceId: 's', connectionId: 'c', eventName: 'fixture.changed',
    }) + '\n'],
    ['derived-contracts.jsonl', JSON.stringify({ contractId: 'legacy-contract' }) + '\n'],
    ['partition-leases.jsonl', JSON.stringify({ partitionId: 'legacy-partition' }) + '\n'],
    ['audit.jsonl', JSON.stringify({ fixture: true }) + '\n'],
    ['audit.jsonl', '{not-audit\n'],
  ];
  for (const [name, contents] of shapes) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'ei-v1-unmarked-shape-'));
    try {
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, name);
      await writeFile(file, contents);
      const before = await snapshot(dir);
      await assert.rejects(new CurrentStore(dir).init());
      assert.deepEqual(await snapshot(dir), before);
      await assert.rejects(readFile(path.join(dir, 'pattern-v2-signature-contract.json')),
        { code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
