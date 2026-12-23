import {
  inspectLegacyJsonlStore,
  LegacyJsonlPreflightError,
} from './v011-jsonl-upgrade-preflight.mjs';

// Read-only diagnosis for a host that must not open a legacy JSONL Home
// with a newer binary. This function never stages a candidate, never writes
// a signature marker, and never authorizes resume or automation shutdown.
const HOST_RESPONSIBILITIES = Object.freeze([
  'Retain the original runtime and store under the host safety policy until a separate operator decision.',
  'Do not point a newer Event Intelligence process at this directory.',
  'Do not write pattern-v2-signature-contract.json onto legacy state.',
  'Do not treat startup refusal as permission to disable automation or to resume a watch.',
  'Back up the whole Home, then inventory it. Paused recreation is a separate snapshot-bound host approval into a different directory.',
  'Paused recreation is lossy. Historical receipts, cursors, deadlines and pattern history stay in the old archive.',
  'safeToResumeOrDeploy stays false. The host owns backup, owner authorization, receipt reconciliation and any later cutover.',
]);

const POPULATED_SUMMARY =
  'Declared 0.11.0 JSONL is not a supported startup target for this package. ' +
  'A newer process must not adopt this unverified legacy state. ' +
  'Keep the old binary and store. Do not disable automation because startup failed. ' +
  'Inventory does not authorize a reset, a resume, or a lossless migration.';

const UNVERIFIED_SUMMARY =
  'Declared 0.11.0 JSONL has no inventoried watch, receipt or pattern history, ' +
  'and the files still do not prove package provenance or writer quiescence. ' +
  'Do not point a newer process at this directory or treat it as an empty v1 store. ' +
  'Keep the old runtime until an operator decides.';

function refusal(code, declaredVersion, extra = {}) {
  return Object.freeze({
    schema: 'ei-legacy-startup-disposition.v1',
    disposition: 'abort-keep-old-runtime',
    action: 'ABORT_AND_KEEP_OLD_RUNTIME',
    status: 'refused',
    code,
    safeToResumeOrDeploy: false,
    resumeAuthorized: false,
    automationSilentlyDisabled: false,
    migrationPerformed: false,
    sourceMutatedByThisCall: false,
    signatureMarkerRewriteAuthorized: false,
    oldRuntimeAndStoreMustBeRetained: true,
    startupCompatible: false,
    inventoryAuthorizesStartup: false,
    pausedRecreationAuthorizesResume: false,
    resetIsLossless: false,
    arbitrarySideEffectsExactlyOnce: false,
    independentProviderCertified: false,
    declaredVersion: typeof declaredVersion === 'string' ? declaredVersion : null,
    startupAttempted: false,
    expectedV1StartupError: extra.expectedV1StartupError ?? null,
    sourceSnapshotSha256: extra.sourceSnapshotSha256 ?? null,
    inventory: extra.inventory ?? null,
    summary: extra.summary ?? summaryFor(code),
    hostResponsibilities: HOST_RESPONSIBILITIES,
  });
}

function summaryFor(code) {
  switch (code) {
    case 'UNSUPPORTED_SOURCE_VERSION':
      return 'Only an explicit declared source version of 0.11.0 can be inventoried. Unknown versions are refused and the directory is left unchanged. Keep the runtime that owns the store.';
    case 'UNSUPPORTED_RECOVERY_OPTION':
      return 'Startup diagnosis accepts only a directory and a declared version. It does not stage, reset, resume or rewrite a store.';
    case 'NOT_A_DIRECTORY':
      return 'The legacy startup path is not a readable directory. No store was created or modified. Keep the existing runtime pointed at the real store.';
    case 'LEGACY_V011_STARTUP_UNSUPPORTED':
      return POPULATED_SUMMARY;
    case 'LEGACY_PROVENANCE_UNVERIFIED':
      return UNVERIFIED_SUMMARY;
    default:
      return 'Legacy startup was refused (' + code + '). The old runtime and store stay in place. This diagnosis did not migrate, resume or disable automation.';
  }
}

function populated(inventory) {
  return inventory.scopes.some(scope => {
    const counts = scope.counts;
    return counts.totalWatches > 0 || counts.latestDeliveries > 0 ||
      counts.oldPatternHistoryRows > 0 || counts.mcpCursorUpdates > 0 ||
      counts.pendingDeadlines > 0 ||
      scope.reasons.includes('SOURCE_CAPABILITY_REDISCOVERY_REQUIRED') ||
      scope.reasons.includes('DERIVED_CONTRACT_REVIEW_REQUIRED');
  });
}

function unmarkedLegacyStateWouldRefuse(inventory) {
  // After the JSONL signature guard treats every persisted row as legacy
  // state, any inventoried nonempty unmarked file predicts the same
  // startup error. Empty directories stay unpredictable: a fresh v1 store
  // may still initialize them.
  return inventory.scopes.some(scope => {
    const counts = scope.counts;
    return counts.totalWatches > 0 || counts.latestDeliveries > 0 ||
      counts.oldPatternHistoryRows > 0 || counts.mcpCursorUpdates > 0 ||
      counts.pendingDeadlines > 0 ||
      scope.reasons.includes('SOURCE_CAPABILITY_REDISCOVERY_REQUIRED') ||
      scope.reasons.includes('DERIVED_CONTRACT_REVIEW_REQUIRED') ||
      scope.reasons.includes('SOURCE_CURSOR_REPLAY_PROOF_REQUIRED') ||
      scope.reasons.includes('PATTERN_HISTORY_NOT_TRANSFERABLE');
  });
}

/**
 * Fail-closed, read-only disposition for a host about to start a newer
 * binary against a legacy JSONL directory. Unsupported input returns a
 * structured refusal. This call does not create a candidate and does not
 * authorize keeping automation dark.
 */
export async function diagnoseUnsupportedLegacyStartup(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return refusal('NOT_A_DIRECTORY', null);
  }
  const unknown = Object.keys(input).filter(key =>
    key !== 'dataDir' && key !== 'declaredVersion');
  if (unknown.length) return refusal('UNSUPPORTED_RECOVERY_OPTION', input.declaredVersion);
  const { dataDir, declaredVersion } = input;
  let inventory;
  try {
    inventory = await inspectLegacyJsonlStore(dataDir, { declaredVersion });
  } catch (error) {
    if (error instanceof LegacyJsonlPreflightError) {
      return refusal(error.code, declaredVersion);
    }
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ||
        error?.code === 'ERR_INVALID_ARG_TYPE') {
      return refusal('NOT_A_DIRECTORY', declaredVersion);
    }
    throw error;
  }
  const hasState = populated(inventory);
  // A read-only inventory is not an actual startup attempt. Predict the
  // Pattern signature refusal whenever inventory shows any persisted
  // unmarked JSONL row, including cursor, occurrence, event-source,
  // derived-contract, lease or audit history. A null prediction still
  // does not imply compatibility.
  const signatureRefusalExpected = unmarkedLegacyStateWouldRefuse(inventory);
  return refusal(
    hasState ? 'LEGACY_V011_STARTUP_UNSUPPORTED' : 'LEGACY_PROVENANCE_UNVERIFIED',
    declaredVersion,
    {
      expectedV1StartupError: signatureRefusalExpected
        ? 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE'
        : null,
      sourceSnapshotSha256: inventory.sourceSnapshotSha256,
      inventory,
      summary: hasState ? POPULATED_SUMMARY : UNVERIFIED_SUMMARY,
    },
  );
}
