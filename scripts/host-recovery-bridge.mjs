// Public host-neutral recovery bridge for persisted EI 0.11 JSONL.
// Same implementation as the repository-local scripts/legacy-recovery-host.mjs
// module. mcp-event-intelligence/host/recovery remains the four-export
// offline inventory, paused recreation and startup-refusal surface.
// This export does not resume watches, certify a provider, or set
// safeToResumeOrDeploy to true.
export {
  createLegacyRecoveryHostBridge,
  openLegacyHostGapJournal,
  prepareLegacyHostRecovery,
  openLegacyOfflineResetContract,
  sealLegacyOfflineResetContract,
} from './legacy-recovery-host.mjs';
