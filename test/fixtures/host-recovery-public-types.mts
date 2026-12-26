import {
  diagnoseUnsupportedLegacyStartup,
  inspectLegacyJsonlStore,
  stageLegacyWatchesPaused,
  LegacyJsonlPreflightError,
  type LegacyStartupDisposition,
} from 'mcp-event-intelligence/host/recovery';

const disposition: LegacyStartupDisposition = await diagnoseUnsupportedLegacyStartup({
  dataDir: './legacy-home',
  declaredVersion: '0.11.0',
});
const refused: false = disposition.safeToResumeOrDeploy;
const notResumed: false = disposition.resumeAuthorized;
const notLossless: false = disposition.resetIsLossless;
const notExactlyOnce: false = disposition.arbitrarySideEffectsExactlyOnce;
const notCertified: false = disposition.independentProviderCertified;
void refused;
void notResumed;
void notLossless;
void notExactlyOnce;
void notCertified;

const inventory = await inspectLegacyJsonlStore('./legacy-home', {
  declaredVersion: '0.11.0',
});
const blocked: 'blocked' = inventory.status;
const historyRows: number = inventory.scopes[0]?.counts.deliveryHistoryRows ?? 0;
const distinctWakes: number = inventory.scopes[0]?.counts.distinctWakeIds ?? 0;
const distinctReceipts: number = inventory.scopes[0]?.counts.distinctDeliveredReceipts ?? 0;
const conflictingReceipts: number = inventory.scopes[0]?.counts.conflictingDeliveredReceipts ?? 0;
void blocked;
void historyRows;
void distinctWakes;
void distinctReceipts;
void conflictingReceipts;

const manifest = await stageLegacyWatchesPaused({
  sourceDir: './legacy-home',
  targetDir: './not-for-traffic',
  expectedSourceSnapshotSha256: inventory.sourceSnapshotSha256,
  declaredVersion: '0.11.0',
  authorizeReset: async () => null,
  authorizeWatch: async () => null,
});
const stillPaused: false = manifest.safeToResumeOrDeploy;
void stillPaused;

const error: LegacyJsonlPreflightError = new LegacyJsonlPreflightError('EXAMPLE');
const code: string = error.code;
void code;
