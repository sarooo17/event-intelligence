import { lstat, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { LegacyJsonlPreflightError } from './v011-jsonl-upgrade-preflight.mjs';

// Inspect or discard an interrupted paused-recovery candidate. This never
// stages watches, never resumes them, and never deletes a foreign directory.
export const STAGING_OWNER_MARKER = '.ei-legacy-staging-owner.json';
export const STAGING_OWNER_SCHEMA = 'ei-legacy-staging-owner.v1';
const STAGING_MANIFEST = 'legacy-recovery-quarantine.json';
const DIGEST = /^[a-f0-9]{64}$/;

const refuse = (code, state) => {
  const error = new LegacyJsonlPreflightError(code);
  if (state) error.state = state;
  throw error;
};

function report(state, extra = {}) {
  return Object.freeze({
    schema: 'ei-legacy-staging-candidate.v1',
    state,
    sourceSnapshotSha256: extra.sourceSnapshotSha256 ?? null,
    migrationPerformed: false,
    safeToResumeOrDeploy: false,
    ...extra,
  });
}

async function lstatOrNull(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function readRegularJson(file) {
  const stat = await lstatOrNull(file);
  if (!stat) return { missing: true };
  if (!stat.isFile()) return { unsafe: true };
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { invalid: true };
    }
    return { value };
  } catch {
    return { invalid: true };
  }
}

function validOwnerMarker(value) {
  return value &&
    value.schema === STAGING_OWNER_SCHEMA &&
    value.sourceVersionDeclared === '0.11.0' &&
    typeof value.sourceSnapshotSha256 === 'string' &&
    DIGEST.test(value.sourceSnapshotSha256);
}

function validManifest(value, digest) {
  return value &&
    value.schema === 'ei-v011-paused-recovery-candidate.v1' &&
    value.sourceSnapshotSha256 === digest;
}

/**
 * Classify a staging target without modifying it. Unknown, foreign,
 * complete or unmarked directories are never treated as discardable.
 */
export async function inspectLegacyStagingCandidate({ targetDir } = {}) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) {
    refuse('STAGING_TARGET_REQUIRED');
  }
  const resolved = path.resolve(targetDir);
  const stat = await lstatOrNull(resolved);
  if (!stat) return report('absent');
  if (!stat.isDirectory()) return report('foreign');

  const marker = await readRegularJson(path.join(resolved, STAGING_OWNER_MARKER));
  if (marker.missing || marker.unsafe || marker.invalid || !validOwnerMarker(marker.value)) {
    return report('foreign');
  }
  const digest = marker.value.sourceSnapshotSha256;
  const manifest = await readRegularJson(path.join(resolved, STAGING_MANIFEST));
  if (manifest.unsafe || manifest.invalid) return report('foreign', { sourceSnapshotSha256: digest });
  if (!manifest.missing) {
    if (!validManifest(manifest.value, digest)) {
      return report('foreign', { sourceSnapshotSha256: digest });
    }
    return report('complete-owned', { sourceSnapshotSha256: digest });
  }
  return report('incomplete-owned', { sourceSnapshotSha256: digest });
}

/**
 * Remove only an incomplete candidate owned by EI staging, and only when
 * the caller binds the original source snapshot. Absent targets are
 * idempotent. Complete or foreign directories stay in place.
 */
export async function discardIncompleteLegacyStagingCandidate({
  targetDir,
  expectedSourceSnapshotSha256,
} = {}) {
  if (typeof expectedSourceSnapshotSha256 !== 'string' ||
      !DIGEST.test(expectedSourceSnapshotSha256)) {
    refuse('SOURCE_SNAPSHOT_DIGEST_REQUIRED');
  }
  const inspected = await inspectLegacyStagingCandidate({ targetDir });
  if (inspected.state === 'absent') {
    return Object.freeze({ removed: false, state: 'absent' });
  }
  if (inspected.state !== 'incomplete-owned') {
    refuse('STAGING_CANDIDATE_NOT_DISCARDABLE', inspected.state);
  }
  if (inspected.sourceSnapshotSha256 !== expectedSourceSnapshotSha256) {
    refuse('STAGING_CANDIDATE_SNAPSHOT_MISMATCH', inspected.state);
  }
  const resolved = path.resolve(targetDir);
  // Re-check immediately before deletion so a replaced foreign tree is kept.
  const verified = await inspectLegacyStagingCandidate({ targetDir: resolved });
  if (verified.state === 'absent') {
    return Object.freeze({ removed: false, state: 'absent' });
  }
  if (verified.state !== 'incomplete-owned' ||
      verified.sourceSnapshotSha256 !== expectedSourceSnapshotSha256) {
    refuse(
      verified.state === 'incomplete-owned'
        ? 'STAGING_CANDIDATE_SNAPSHOT_MISMATCH'
        : 'STAGING_CANDIDATE_NOT_DISCARDABLE',
      verified.state,
    );
  }
  await rm(resolved, { recursive: true, force: false });
  return Object.freeze({ removed: true, state: 'incomplete-owned' });
}
