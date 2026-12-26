/** Offline 0.11.0 JSONL inventory, lossy paused recreation, and startup refusal.
 * Not a live migration. safeToResumeOrDeploy is false. Node 22+.
 * The host keeps the old runtime and store when startup is refused.
 */

export class LegacyJsonlPreflightError extends Error {
  readonly code: string;
  constructor(code: string);
}

export interface LegacyJsonlScopeInventory {
  scope: string;
  counts: {
    totalWatches: number;
    activeOrPausedWatches: number;
    missingWatchOwner: number;
    v1SchemaCompatibleWatches: number;
    latestDeliveries: number;
    deliveredReceipts: number;
    inFlightDeliveries: number;
    pendingDeadlines: number;
    invalidDeliveredReceipts: number;
    mcpCursorUpdates: number;
    oldPatternHistoryRows: number;
    /** Append-only wake-delivery rows, including superseded history. */
    deliveryHistoryRows: number;
    distinctWakeIds: number;
    /** Distinct host runtimeReceiptId values across delivered history rows. */
    distinctDeliveredReceipts: number;
    /** wakeIds with more than one delivered receipt or a changed identity. */
    conflictingDeliveredReceipts: number;
  };
  reasons: string[];
}

export interface LegacyJsonlInventory {
  schema: 'ei-legacy-jsonl-preflight.v1';
  declaredVersion: '0.11.0';
  status: 'blocked';
  migrationPerformed: false;
  sourceReadOnly: true;
  provenanceVerifiedByFiles: false;
  operatorQuiescenceVerifiedByFiles: false;
  sourceSnapshotSha256: string;
  scopeCount: number;
  scopes: LegacyJsonlScopeInventory[];
}

export function inspectLegacyJsonlStore(
  dataDir: string,
  options: { declaredVersion: '0.11.0' },
): Promise<LegacyJsonlInventory>;

export interface LegacyResetDecisionRequest {
  mode: 'reset-and-recreate-paused';
  sourceVersion: '0.11.0';
  sourceSnapshotSha256: string;
  watchCount: number;
  deliveredReceiptCount: number;
  historicalStateNotImported: true;
  downtimeRequired: true;
  separateBackupRequired: true;
}

export interface LegacyResetDecision extends LegacyResetDecisionRequest {
  approvalId: string;
  acceptsHistoricalLoss: true;
  acceptsDowntime: true;
  backupVerifiedByHost: true;
}

export interface LegacyAuthority {
  type: string;
  principal_id: string;
  tenant_id?: string;
}

export interface LegacyPausedRecoveryManifest {
  schema: 'ei-v011-paused-recovery-candidate.v1';
  status: 'quarantined-paused-not-cutover-ready';
  sourceVersionDeclared: '0.11.0';
  recoveryMode: 'reset-and-recreate-paused';
  operatorApprovalId: string;
  historicalLossAcceptedByHost: true;
  downtimeAcceptedByHost: true;
  backupVerifiedByHost: true;
  sourceSnapshotSha256: string;
  stagedWatches: number;
  originalDeliveredReceipts: number;
  sourceCursorImported: false;
  oldReceiptsImported: false;
  oldPatternHistoryImported: false;
  oldTemporalDeadlinesImported: false;
  pendingLegacyDeadlines: 0;
  oldMcpEventsImported: false;
  allWatchesPaused: true;
  hostReauthorizationWasCallbackBased: true;
  safeToResumeOrDeploy: false;
}

export function stageLegacyWatchesPaused(options: {
  sourceDir: string;
  targetDir: string;
  expectedSourceSnapshotSha256: string;
  declaredVersion: '0.11.0';
  authorizeReset: (request: LegacyResetDecisionRequest) => Promise<LegacyResetDecision | null>;
  authorizeWatch: (request: {
    scopeId: string;
    resetApprovalId: string;
    sourceSnapshotSha256: string;
    legacyOwner: LegacyAuthority | null;
    definition: {
      triggerId: string;
      version: string;
      clauses?: unknown;
      pattern?: unknown;
      withinMs?: number;
      target?: unknown;
    };
  }) => Promise<{ owner: LegacyAuthority; actor: LegacyAuthority } | null>;
}): Promise<LegacyPausedRecoveryManifest>;

export interface LegacyStartupDisposition {
  schema: 'ei-legacy-startup-disposition.v1';
  disposition: 'abort-keep-old-runtime';
  action: 'ABORT_AND_KEEP_OLD_RUNTIME';
  status: 'refused';
  code: string;
  safeToResumeOrDeploy: false;
  resumeAuthorized: false;
  automationSilentlyDisabled: false;
  migrationPerformed: false;
  sourceMutatedByThisCall: false;
  signatureMarkerRewriteAuthorized: false;
  oldRuntimeAndStoreMustBeRetained: true;
  startupCompatible: false;
  inventoryAuthorizesStartup: false;
  pausedRecreationAuthorizesResume: false;
  resetIsLossless: false;
  arbitrarySideEffectsExactlyOnce: false;
  independentProviderCertified: false;
  declaredVersion: string | null;
  /** Inventory only: no runtime startup is attempted. */
  startupAttempted: false;
  /** Conservative prediction that unmarked persisted JSONL will be refused; null does not imply compatibility. */
  expectedV1StartupError: 'EVENT_INTELLIGENCE_PATTERN_V2_SIGNATURE_INCOMPATIBLE' | null;
  sourceSnapshotSha256: string | null;
  inventory: LegacyJsonlInventory | null;
  summary: string;
  hostResponsibilities: readonly string[];
}

export function diagnoseUnsupportedLegacyStartup(input?: {
  dataDir?: string;
  declaredVersion?: string;
}): Promise<LegacyStartupDisposition>;
