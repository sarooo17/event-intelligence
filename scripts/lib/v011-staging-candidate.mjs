// Inspect and explicitly discard interrupted paused-recovery staging candidates.
// Classification never mutates the target. Discard removes only an
// incomplete-owned candidate whose marker matches the expected snapshot.
import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { LegacyJsonlPreflightError } from './v011-jsonl-upgrade-preflight.mjs';

export const STAGING_OWNER_MARKER = '.ei-legacy-staging-owner.json';
export const STAGING_OWNER_SCHEMA = 'ei-legacy-staging-owner.v1';
export const QUARANTINE_MANIFEST = 'legacy-recovery-quarantine.json';

const refuse = (code, detail) => {
  const error = new LegacyJsonlPreflightError(code);
  if (detail) Object.assign(error, detail);
  return error;
};
const isSha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);

async function lstatOrNull(p) {
  try { return await lstat(p); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

async function readJsonOrNull(p) {
  try { return JSON.parse(await readFile(p, 'utf8')); }
  catch { return null; }
}

function validOwnerMarker(marker) {
  return marker && typeof marker === 'object' &&
    marker.schema === STAGING_OWNER_SCHEMA &&
    isSha(marker.sourceSnapshotSha256) &&
    marker.sourceVersionDeclared === '0.11.0';
}

/**
 * Classify targetDir without modifying it.
 * states: absent | incomplete-owned | complete-owned | foreign
 */
export async function inspectLegacyStagingCandidate({ targetDir } = {}) {
  if (!targetDir || typeof targetDir !== 'string') throw refuse('STAGING_TARGET_REQUIRED');
  const report = (state, extra = {}) => Object.freeze({
    schema: 'ei-legacy-staging-candidate.v1',
    state,
    sourceSnapshotSha256: null,
    safeToDelete: false,
    entries: 0,
    ...extra,
  });
  const stat = await lstatOrNull(targetDir);
  if (!stat) return report('absent');
  if (!stat.isDirectory() || stat.isSymbolicLink()) return report('foreign');

  const entries = await readdir(targetDir);
  const markerStat = await lstatOrNull(path.join(targetDir, STAGING_OWNER_MARKER));
  if (!markerStat || !markerStat.isFile()) return report('foreign', { entries: entries.length });
  const marker = await readJsonOrNull(path.join(targetDir, STAGING_OWNER_MARKER));
  if (!validOwnerMarker(marker)) return report('foreign', { entries: entries.length });

  const manifestStat = await lstatOrNull(path.join(targetDir, QUARANTINE_MANIFEST));
  if (!manifestStat) {
    return report('incomplete-owned', {
      sourceSnapshotSha256: marker.sourceSnapshotSha256,
      safeToDelete: true,
      entries: entries.length,
    });
  }
  const manifest = manifestStat.isFile()
    ? await readJsonOrNull(path.join(targetDir, QUARANTINE_MANIFEST)) : null;
  if (manifest?.schema !== 'ei-v011-paused-recovery-candidate.v1' ||
      manifest?.sourceSnapshotSha256 !== marker.sourceSnapshotSha256) {
    return report('foreign', { entries: entries.length });
  }
  return report('complete-owned', {
    sourceSnapshotSha256: marker.sourceSnapshotSha256,
    entries: entries.length,
  });
}

/**
 * Remove ONLY an incomplete-owned candidate whose marker matches
 * expectedSourceSnapshotSha256. Does not follow symlinks. Never the source.
 */
export async function discardIncompleteLegacyStagingCandidate({
  targetDir,
  expectedSourceSnapshotSha256,
  sourceDir,
} = {}) {
  if (!isSha(expectedSourceSnapshotSha256)) throw refuse('SOURCE_SNAPSHOT_DIGEST_REQUIRED');
  const before = await inspectLegacyStagingCandidate({ targetDir });
  if (before.state === 'absent') {
    return Object.freeze({ removed: false, state: 'absent' });
  }
  if (sourceDir) {
    const target = await realpath(targetDir);
    let source;
    try { source = await realpath(sourceDir); } catch { source = path.resolve(sourceDir); }
    if (target === source || target.startsWith(source + path.sep) ||
        source.startsWith(target + path.sep)) {
      throw refuse('SOURCE_TARGET_OVERLAP', { state: before.state });
    }
  }
  if (before.state !== 'incomplete-owned' || before.safeToDelete !== true) {
    throw refuse('STAGING_CANDIDATE_NOT_DISCARDABLE', { state: before.state });
  }
  if (before.sourceSnapshotSha256 !== expectedSourceSnapshotSha256) {
    throw refuse('STAGING_CANDIDATE_SNAPSHOT_MISMATCH', { state: before.state });
  }
  // Recheck immediately before removal to shrink the TOCTOU window.
  const again = await inspectLegacyStagingCandidate({ targetDir });
  if (again.state !== 'incomplete-owned' ||
      again.sourceSnapshotSha256 !== expectedSourceSnapshotSha256) {
    throw refuse('STAGING_CANDIDATE_NOT_DISCARDABLE', { state: again.state });
  }
  await rm(targetDir, { recursive: true, force: false });
  return Object.freeze({ removed: true, state: 'absent' });
}

/** Map a raw EEXIST onto the stable staging refusal, with candidate state. */
export async function describeExistingStagingTarget(targetDir, error) {
  if (error?.code !== 'EEXIST') return error;
  const candidate = await inspectLegacyStagingCandidate({ targetDir });
  return refuse('STAGING_TARGET_EXISTS', { state: candidate.state });
}
