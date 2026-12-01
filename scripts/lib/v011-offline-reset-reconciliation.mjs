import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, readFile, readdir, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { LegacyJsonlPreflightError } from './v011-jsonl-upgrade-preflight.mjs';

// Host-owned ledger for an explicit offline reset/recreation.
// One local writer. It reconciles old receipts and fences new host effects.
// It does not activate a watch, rewrite an old archive, or certify a provider.
const refuse = code => { throw new LegacyJsonlPreflightError(code); };
const SCHEMA = 'ei-host-legacy-offline-reset-reconciliation.v1';
const FILE = 'host-legacy-offline-reset-reconciliation.json';
const LOCK = FILE + '.transition-lock';
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_RECEIPTS = 1024;
const MAX_ARCHIVED_EVENTS = 10000;
const LOSSY = 'RESET_IS_LOSSY_NOT_LOSSLESS';
const FRONTIER = 'REPLAY_FRONTIER_IS_ARCHIVED_EVENT_ID_SET_NOT_PROVIDER_COMPLETENESS';
const SYNTHETIC = 'INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE';
const OBSERVATION = 'HOST_SUPPLIED_OBSERVATION_NOT_INDEPENDENT_CERTIFICATION';

const sha = value => createHash('sha256').update(value).digest('hex');
const validSha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validId = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 240 && value === value.trim();
const validEventId = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 512 && value === value.trim();
const validCursor = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 4096;

function canonicalReceipt(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) ||
      !validId(row.receiptId) || !validId(row.wakeId) ||
      !validId(row.triggerId) || !validId(row.triggerVersion)) {
    refuse('RESET_RECONCILIATION_BINDING_REQUIRED');
  }
  return {
    receiptId: row.receiptId,
    wakeId: row.wakeId,
    triggerId: row.triggerId,
    triggerVersion: row.triggerVersion,
  };
}

function uniqueReceipts(rows, label) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_RECEIPTS) {
    refuse(label);
  }
  const receipts = rows.map(canonicalReceipt);
  const receiptIds = new Set();
  const wakeIds = new Set();
  for (const row of receipts) {
    if (receiptIds.has(row.receiptId) || wakeIds.has(row.wakeId)) refuse(label);
    receiptIds.add(row.receiptId);
    wakeIds.add(row.wakeId);
  }
  receipts.sort((a, b) => a.wakeId < b.wakeId ? -1 : a.wakeId > b.wakeId ? 1 : 0);
  return receipts;
}

function archivedIds(ids) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_ARCHIVED_EVENTS) {
    refuse('RESET_RECONCILIATION_SOURCE_MISMATCH');
  }
  const sorted = [...ids];
  const seen = new Set();
  for (const id of sorted) {
    if (!validEventId(id) || seen.has(id)) refuse('RESET_RECONCILIATION_SOURCE_MISMATCH');
    seen.add(id);
  }
  sorted.sort();
  return sorted;
}

function classifyEvidence(evidence, legacyCursor, sourceIdentitySha256) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    refuse('PROVIDER_EVIDENCE_CLASS_REQUIRED');
  }
  if (evidence.independentProviderCertified === true) {
    refuse('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED');
  }
  switch (evidence.class) {
    case 'synthetic-host-declared':
      return {
        evidenceClass: 'synthetic-host-declared',
        observation: null,
        limitations: [LOSSY, FRONTIER, SYNTHETIC],
      };
    case 'independently-observed':
      if (!validId(evidence.observationId) ||
          evidence.observedLegacyCursor !== legacyCursor ||
          evidence.observationDigest !== sourceIdentitySha256) {
        refuse('INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE');
      }
      return {
        evidenceClass: 'independently-observed',
        observation: {
          observationId: evidence.observationId,
          observedLegacyCursor: legacyCursor,
          observationDigest: sourceIdentitySha256,
        },
        // A host-supplied observation is not EI's independent certification.
        limitations: [LOSSY, FRONTIER, OBSERVATION],
      };
    default:
      refuse('PROVIDER_EVIDENCE_CLASS_REQUIRED');
  }
}

function assertApproval(approval, binding) {
  if (!approval || typeof approval !== 'object' || Array.isArray(approval) ||
      approval.mode !== 'reset-and-recreate-paused' ||
      approval.sourceVersion !== '0.11.0' ||
      approval.sourceSnapshotSha256 !== binding.sourceSnapshotSha256 ||
      approval.sourceIdentitySha256 !== binding.sourceIdentitySha256 ||
      approval.ownerPrincipalId !== binding.ownerPrincipalId ||
      approval.authorityEpoch !== binding.authorityEpoch ||
      !validId(approval.approvalId) ||
      approval.acceptsHistoricalLoss !== true ||
      approval.acceptsDowntime !== true ||
      approval.backupVerifiedByHost !== true) {
    refuse('RESET_RECONCILIATION_APPROVAL_REQUIRED');
  }
  return approval.approvalId;
}

function sameLimitations(actual, evidenceClass) {
  const expected = evidenceClass === 'synthetic-host-declared'
    ? [LOSSY, FRONTIER, SYNTHETIC]
    : evidenceClass === 'independently-observed'
      ? [LOSSY, FRONTIER, OBSERVATION]
      : null;
  if (!expected || !Array.isArray(actual) || actual.length !== expected.length) return false;
  return expected.every((code, index) => actual[index] === code);
}

function validateRecord(record, expected) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      record.schema !== SCHEMA) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  if (record.runtimeId !== expected.runtimeId ||
      record.tenantId !== expected.tenantId ||
      record.scopeId !== 'default' ||
      record.ownerPrincipalId !== expected.ownerPrincipalId ||
      record.authorityEpoch !== expected.authorityEpoch ||
      record.sourceSnapshotSha256 !== expected.sourceSnapshotSha256 ||
      record.sourceIdentitySha256 !== expected.sourceIdentitySha256 ||
      record.legacyCursor !== expected.legacyCursor) {
    refuse('RESET_RECONCILIATION_BINDING_MISMATCH');
  }
  if (record.sourceVersion !== '0.11.0' ||
      record.recoveryMode !== 'reset-and-recreate-paused' ||
      !validId(record.approvalId) ||
      record.acceptsHistoricalLoss !== true ||
      record.acceptsDowntime !== true ||
      record.backupVerifiedByHost !== true ||
      record.independentProviderCertified !== false ||
      record.safeToResumeOrDeploy !== false ||
      !sameLimitations(record.limitations, record.evidenceClass) ||
      !Number.isSafeInteger(record.revision) || record.revision < 0 ||
      !Number.isSafeInteger(record.historicalReplayCount) ||
      record.historicalReplayCount < 0 ||
      !['open', 'rolled-back-pre-effect'].includes(record.disposition) ||
      record.archivedEventIdsSha256 !== sha(JSON.stringify(record.archivedEventIds)) ||
      record.archivedEventIdsSha256 !== record.sourceIdentitySha256) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  let historical;
  let archived;
  try {
    historical = uniqueReceipts(record.historicalReceipts, 'RESET_RECONCILIATION_RECORD_TAMPERED');
    archived = archivedIds(record.archivedEventIds);
  } catch (error) {
    if (error instanceof LegacyJsonlPreflightError &&
        error.code !== 'RESET_RECONCILIATION_RECORD_TAMPERED') {
      refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
    }
    throw error;
  }
  if (sha(JSON.stringify(historical)) !== record.historicalReceiptsSha256 ||
      JSON.stringify(historical) !== JSON.stringify(record.historicalReceipts) ||
      JSON.stringify(archived) !== JSON.stringify(record.archivedEventIds)) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  if (!Array.isArray(record.newReceipts) || record.newReceipts.length > MAX_RECEIPTS) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  const seenEvents = new Set();
  const seenReceipts = new Set();
  for (const row of record.newReceipts) {
    const receipt = canonicalReceipt(row);
    if (!validEventId(row.eventId) || seenEvents.has(row.eventId) ||
        seenReceipts.has(receipt.receiptId) ||
        archived.includes(row.eventId) ||
        JSON.stringify(receipt) !== JSON.stringify({
          receiptId: row.receiptId, wakeId: row.wakeId,
          triggerId: row.triggerId, triggerVersion: row.triggerVersion,
        })) {
      refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
    }
    seenEvents.add(row.eventId);
    seenReceipts.add(receipt.receiptId);
  }
  if (record.evidenceClass === 'independently-observed') {
    const observation = record.observation;
    if (!observation || observation.observationId === undefined ||
        !validId(observation.observationId) ||
        observation.observedLegacyCursor !== record.legacyCursor ||
        observation.observationDigest !== record.sourceIdentitySha256) {
      refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
    }
  } else if (record.observation !== null) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  return record;
}

function publicStatus(record) {
  return Object.freeze({
    schema: record.schema,
    revision: record.revision,
    disposition: record.disposition,
    safeToResumeOrDeploy: false,
    independentProviderCertified: false,
    evidenceClass: record.evidenceClass,
    limitations: Object.freeze([...record.limitations]),
    approvalId: record.approvalId,
    legacyCursor: record.legacyCursor,
    historicalReceiptsReconciled: record.historicalReceipts.length,
    newReceiptCount: record.newReceipts.length,
    historicalReplayCount: record.historicalReplayCount,
    archivedEventIdsSha256: record.archivedEventIdsSha256,
    newReceipts: Object.freeze(record.newReceipts.map(row => Object.freeze({
      eventId: row.eventId,
      receiptId: row.receiptId,
      wakeId: row.wakeId,
      triggerId: row.triggerId,
      triggerVersion: row.triggerVersion,
    }))),
  });
}

function assertActor(record, actor) {
  if (!actor || typeof actor !== 'object' || Array.isArray(actor)) {
    refuse('RESET_RECONCILIATION_BINDING_REQUIRED');
  }
  if (actor.ownerPrincipalId !== record.ownerPrincipalId) {
    refuse('RESET_RECONCILIATION_OWNER_MISMATCH');
  }
  if (actor.authorityEpoch !== record.authorityEpoch) {
    refuse('RESET_RECONCILIATION_EPOCH_MISMATCH');
  }
  if (actor.sourceSnapshotSha256 !== record.sourceSnapshotSha256 ||
      actor.sourceIdentitySha256 !== record.sourceIdentitySha256) {
    refuse('RESET_RECONCILIATION_SOURCE_MISMATCH');
  }
  if (actor.runtimeId !== record.runtimeId || actor.tenantId !== record.tenantId ||
      (actor.scopeId !== undefined && actor.scopeId !== 'default')) {
    refuse('RESET_RECONCILIATION_BINDING_MISMATCH');
  }
}

async function syncDirectory(dir) {
  const handle = await open(dir, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function assertNoTransitionLock(dir) {
  try { await lstat(path.join(dir, LOCK)); }
  catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  refuse('RESET_RECONCILIATION_TRANSITION_LOCKED');
}

async function withTransitionLock(dir, fn) {
  const filename = path.join(dir, LOCK);
  let handle;
  try { handle = await open(filename, 'wx', 0o600); }
  catch (error) {
    if (error?.code === 'EEXIST') refuse('RESET_RECONCILIATION_TRANSITION_LOCKED');
    throw error;
  }
  try { await handle.sync(); } finally { await handle.close(); }
  await syncDirectory(dir);
  let result;
  let refusal;
  try { result = await fn(); }
  catch (error) {
    if (!(error instanceof LegacyJsonlPreflightError)) throw error;
    refusal = error;
  }
  await unlink(filename);
  await syncDirectory(dir);
  if (refusal) throw refusal;
  return result;
}

async function assertNoPartialFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  if (entries.some(entry => entry.name.startsWith(FILE + '.pending-'))) {
    refuse('RESET_RECONCILIATION_INTERRUPTED_WRITE');
  }
}

async function readRecord(dir, expected) {
  await assertNoPartialFiles(dir);
  const file = path.join(dir, FILE);
  let stat;
  try { stat = await lstat(file); }
  catch (error) {
    if (error?.code === 'ENOENT') refuse('RESET_RECONCILIATION_MISSING');
    throw error;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  let record;
  try { record = JSON.parse(await readFile(file, 'utf8')); }
  catch { refuse('RESET_RECONCILIATION_RECORD_TAMPERED'); }
  return validateRecord(record, expected);
}

async function durableReplace(dir, state, { exclusive = false } = {}) {
  const filename = path.join(dir, FILE);
  const text = JSON.stringify(state) + '\n';
  if (Buffer.byteLength(text) > MAX_FILE_BYTES) {
    refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
  }
  if (exclusive) {
    const handle = await open(filename, 'wx', 0o600);
    try { await handle.writeFile(text); await handle.sync(); }
    finally { await handle.close(); }
  } else {
    const tmp = path.join(dir, FILE + '.pending-' + randomUUID());
    const handle = await open(tmp, 'wx', 0o600);
    try { await handle.writeFile(text); await handle.sync(); }
    finally { await handle.close(); }
    await rename(tmp, filename);
  }
  await syncDirectory(dir);
}

function bindingFrom(input) {
  const binding = {
    runtimeId: input?.runtimeId,
    tenantId: input?.tenantId,
    scopeId: input?.scopeId ?? 'default',
    ownerPrincipalId: input?.ownerPrincipalId,
    authorityEpoch: input?.authorityEpoch,
    sourceSnapshotSha256: input?.sourceSnapshotSha256,
    sourceIdentitySha256: input?.sourceIdentitySha256,
    legacyCursor: input?.legacyCursor,
  };
  if (!validId(binding.runtimeId) || !validId(binding.tenantId) ||
      binding.scopeId !== 'default' || !validId(binding.ownerPrincipalId) ||
      !validId(binding.authorityEpoch) || !validSha(binding.sourceSnapshotSha256) ||
      !validSha(binding.sourceIdentitySha256) || !validCursor(binding.legacyCursor)) {
    refuse('RESET_RECONCILIATION_BINDING_REQUIRED');
  }
  return binding;
}

/**
 * Create or reopen the durable reset ledger.
 * mode=open never creates a missing ledger and never accepts a new approval.
 * A crash mid-replace or a held transition lock stays fail-closed.
 */
export async function openLegacyOfflineResetContract({
  directory, mode, approval, historicalReceipts, archivedEventIds, evidence,
  ...identity
} = {}) {
  if (typeof directory !== 'string' || !directory || !['create', 'open'].includes(mode)) {
    refuse('RESET_RECONCILIATION_BINDING_REQUIRED');
  }
  const binding = bindingFrom(identity);
  if (mode === 'open' && (approval !== undefined || historicalReceipts !== undefined ||
      archivedEventIds !== undefined || evidence !== undefined)) {
    refuse('RESET_RECONCILIATION_OPEN_IS_READ_BINDING');
  }
  const dir = await realpath(directory);
  const stat = await lstat(dir);
  if (!stat.isDirectory()) refuse('RESET_RECONCILIATION_DIRECTORY_INVALID');
  if (mode === 'create') {
    const receipts = uniqueReceipts(historicalReceipts, 'RESET_RECONCILIATION_BINDING_REQUIRED');
    const ids = archivedIds(archivedEventIds);
    const idDigest = sha(JSON.stringify(ids));
    if (idDigest !== binding.sourceIdentitySha256) {
      refuse('RESET_RECONCILIATION_SOURCE_MISMATCH');
    }
    const evidenceRecord = classifyEvidence(
      evidence, binding.legacyCursor, binding.sourceIdentitySha256);
    const approvalId = assertApproval(approval, binding);
    await withTransitionLock(dir, async () => {
      await assertNoPartialFiles(dir);
      const existing = await readdir(dir);
      if (existing.includes(FILE)) refuse('RESET_RECONCILIATION_ALREADY_EXISTS');
      await durableReplace(dir, {
        schema: SCHEMA,
        ...binding,
        sourceVersion: '0.11.0',
        recoveryMode: 'reset-and-recreate-paused',
        approvalId,
        acceptsHistoricalLoss: true,
        acceptsDowntime: true,
        backupVerifiedByHost: true,
        evidenceClass: evidenceRecord.evidenceClass,
        observation: evidenceRecord.observation,
        limitations: evidenceRecord.limitations,
        independentProviderCertified: false,
        safeToResumeOrDeploy: false,
        historicalReceipts: receipts,
        historicalReceiptsSha256: sha(JSON.stringify(receipts)),
        archivedEventIds: ids,
        archivedEventIdsSha256: idDigest,
        newReceipts: [],
        historicalReplayCount: 0,
        disposition: 'open',
        revision: 0,
      }, { exclusive: true });
    });
  } else {
    await assertNoTransitionLock(dir);
    await readRecord(dir, binding);
  }

  let queue = Promise.resolve();
  const update = fn => {
    const task = queue.then(() => withTransitionLock(dir, async () => {
      const current = await readRecord(dir, binding);
      const next = await fn(current);
      if (!next) return current;
      const replacement = { ...current, ...next, revision: current.revision + 1 };
      validateRecord(replacement, binding);
      await durableReplace(dir, replacement);
      return replacement;
    }));
    queue = task.catch(() => {});
    return task;
  };

  return Object.freeze({
    runtimeId: binding.runtimeId,
    tenantId: binding.tenantId,
    scopeId: 'default',
    ownerPrincipalId: binding.ownerPrincipalId,
    authorityEpoch: binding.authorityEpoch,
    safeToResumeOrDeploy: false,
    independentProviderCertified: false,
    async status() {
      await assertNoTransitionLock(dir);
      return publicStatus(await readRecord(dir, binding));
    },
    async observeHistoricalReplay(actor) {
      return update(current => {
        assertActor(current, actor);
        if (!validEventId(actor?.eventId) || !current.archivedEventIds.includes(actor.eventId)) {
          refuse('HISTORICAL_REPLAY_IDENTITY_MISMATCH');
        }
        if (current.disposition !== 'open') return null;
        const historicalReplayCount = current.historicalReplayCount + 1;
        if (!Number.isSafeInteger(historicalReplayCount)) {
          refuse('RESET_RECONCILIATION_RECORD_TAMPERED');
        }
        return { historicalReplayCount };
      }).then(record => Object.freeze({
        additionalHostEffects: 0,
        disposition: record.disposition === 'open' ? 'historical-replay' : record.disposition,
        eventId: actor?.eventId,
        independentProviderCertified: false,
        safeToResumeOrDeploy: false,
      }));
    },
    async commitNewWake(actor) {
      const receipt = canonicalReceipt(actor);
      if (!validEventId(actor?.eventId)) refuse('RESET_RECONCILIATION_BINDING_REQUIRED');
      let additionalHostEffects = 0;
      const record = await update(current => {
        assertActor(current, actor);
        if (current.disposition !== 'open') refuse('RESET_ROLLED_BACK_BEFORE_EFFECT');
        if (current.archivedEventIds.includes(actor.eventId)) {
          refuse('HISTORICAL_REPLAY_EFFECT_REFUSED');
        }
        const existing = current.newReceipts.find(row => row.eventId === actor.eventId);
        if (existing) {
          if (existing.receiptId !== receipt.receiptId ||
              existing.wakeId !== receipt.wakeId ||
              existing.triggerId !== receipt.triggerId ||
              existing.triggerVersion !== receipt.triggerVersion) {
            refuse('NEW_WAKE_RECEIPT_CONFLICT');
          }
          return null;
        }
        if (current.newReceipts.some(row => row.receiptId === receipt.receiptId) ||
            current.newReceipts.length >= MAX_RECEIPTS) {
          refuse('NEW_WAKE_RECEIPT_CONFLICT');
        }
        additionalHostEffects = 1;
        return {
          newReceipts: [...current.newReceipts, { eventId: actor.eventId, ...receipt }],
        };
      });
      return Object.freeze({
        additionalHostEffects,
        duplicate: additionalHostEffects === 0,
        eventId: actor.eventId,
        receiptId: receipt.receiptId,
        disposition: additionalHostEffects === 1 ? 'new-wake' : 'duplicate-new-wake',
        newReceiptCount: record.newReceipts.length,
        independentProviderCertified: false,
        safeToResumeOrDeploy: false,
      });
    },
    async rollbackPreEffect(actor) {
      if (!validId(actor?.approvalId)) refuse('RESET_RECONCILIATION_APPROVAL_REQUIRED');
      const record = await update(current => {
        assertActor(current, actor);
        if (actor.approvalId !== current.approvalId) {
          refuse('RESET_RECONCILIATION_APPROVAL_REQUIRED');
        }
        if (current.newReceipts.length > 0) refuse('POST_EFFECT_ROLLBACK_REFUSED');
        if (current.disposition === 'rolled-back-pre-effect') return null;
        return { disposition: 'rolled-back-pre-effect' };
      });
      return Object.freeze({
        ...publicStatus(record),
        additionalHostEffects: 0,
      });
    },
    assertIndependentProviderCertification() {
      refuse('INDEPENDENT_PROVIDER_CERTIFICATION_REFUSED');
    },
  });
}
