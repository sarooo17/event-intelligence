import {
  createLegacyRecoveryHostBridge,
  openLegacyHostGapJournal,
  openLegacyOfflineResetContract,
  prepareLegacyHostRecovery,
  sealLegacyOfflineResetContract,
  type LegacyRecoveryHostPorts,
  type LegacyRecoveryHostRehearsal,
} from 'mcp-event-intelligence/host/recovery/bridge';

const ports: LegacyRecoveryHostPorts = {
  runtimeId: 'runtime',
  tenantId: 'tenant',
  scopeId: 'default',
  authority: {
    assertExclusive: async (binding) => ({
      exclusive: true,
      epoch: 'epoch-1',
      runtimeId: 'runtime',
      tenantId: 'tenant',
      scopeId: 'default',
      sourceSnapshotSha256: binding.sourceSnapshotSha256,
      sourceIdentitySha256: binding.sourceIdentitySha256,
    }),
  },
  receipts: { lookup: async () => null },
  source: { attestContinuity: async () => null },
  checkpoints: { readDurable: async () => null },
};

const host = createLegacyRecoveryHostBridge(ports);
const scope: 'default' = host.scopeId;
void scope;

const journal = await openLegacyHostGapJournal({
  directory: './host-journal',
  mode: 'create',
  tenantId: 'tenant',
  sourceSnapshotSha256: 'a'.repeat(64),
  sourceIdentitySha256: 'b'.repeat(64),
  authorityEpoch: 'epoch-1',
});

const rehearsal: LegacyRecoveryHostRehearsal = await prepareLegacyHostRecovery({
  host,
  journal,
  sourceDir: './legacy-home',
  declaredVersion: '0.11.0',
  expectedSourceSnapshotSha256: 'a'.repeat(64),
  sourceIdentitySha256: 'b'.repeat(64),
});
const refused: false = rehearsal.safeToResumeOrDeploy;
const notCertified: false = rehearsal.independentProviderCertified;
void refused;
void notCertified;

const contract = await openLegacyOfflineResetContract({
  directory: './reset-ledger',
  mode: 'create',
  runtimeId: 'runtime',
  tenantId: 'tenant',
  ownerPrincipalId: 'owner',
  authorityEpoch: 'epoch-1',
  sourceSnapshotSha256: 'a'.repeat(64),
  sourceIdentitySha256: 'b'.repeat(64),
  legacyCursor: 'cursor',
  canonicalSourceDir: './legacy-home',
});
const stillRefused: false = contract.safeToResumeOrDeploy;
void stillRefused;

const sealed = await sealLegacyOfflineResetContract({
  rehearsal,
  directory: './reset-ledger',
  ownerPrincipalId: 'owner',
});
const sealedRefused: false = sealed.safeToResumeOrDeploy;
void sealedRefused;
