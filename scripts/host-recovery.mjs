export {
  inspectLegacyJsonlStore,
  LegacyJsonlPreflightError,
} from './lib/v011-jsonl-upgrade-preflight.mjs';
export { stageLegacyWatchesPaused } from './lib/v011-jsonl-paused-recovery.mjs';
export { diagnoseUnsupportedLegacyStartup } from './lib/v011-legacy-startup-disposition.mjs';

// Public offline boundary only. Active replay, gap journals, worker epochs
// and effect ledgers stay in scripts/legacy-recovery-host.mjs and are not exported.
// Successful paused recreation still reports safeToResumeOrDeploy false
// and does not rewrite the legacy directory.
