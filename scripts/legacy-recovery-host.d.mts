/** Draft host-neutral upgrade/recovery boundary for persisted EI 0.11 JSONL.
 * Not a production cutover API. Node 22+; one-writer offline rehearsal only.
 * Host callbacks MUST enforce their claims independently of EI.
 */
export interface LegacyRecoveryBinding {
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
}

export interface LegacyRecoveryExclusiveProof {
  exclusive: true;
  epoch: string;
  runtimeId: string;
  tenantId: string;
  scopeId: 'default';
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
}

export interface LegacyRecoveryHostPorts {
  runtimeId: string;
  tenantId: string;
  /** Historical v0.11 JSONL recovery supports default only; EI itself supports multi-scope. */
  scopeId?: 'default';
  authority: {
    assertExclusive(input: LegacyRecoveryBinding & {
      runtimeId: string;
      tenantId: string;
      scopeId: 'default';
    }): Promise<LegacyRecoveryExclusiveProof>;
  };
  receipts: {
    lookup(input: {
      runtimeId: string;
      tenantId: string;
      scopeId: 'default';
      epoch: string;
      receiptId: string;
      wakeId: string;
      triggerId: string;
      triggerVersion: string;
    }): Promise<null | {
      receiptId: string;
      wakeId: string;
      runtimeId: string;
      tenantId: string;
      scopeId: 'default';
      state: 'durable';
      principalKind: 'system';
      principalSource: 'automation';
    }>;
  };
  source: {
    attestContinuity(evidence: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  };
  checkpoints: {
    /** MUST read committed state and its writer epoch from the host's authoritative durable source-progress storage, not echo the requested epoch. */
    readDurable(input: {
      runtimeId: string; tenantId: string; scopeId: 'default';
      epoch: string; connectionId: string; eventName: string; cursor: string;
    }): Promise<null | {
      runtimeId: string;
      tenantId: string;
      scopeId: 'default';
      epoch: string;
      connectionId: string;
      eventName: string;
      cursor: string;
      durable: true;
      gapUnresolved: false;
      truncated: false;
    }>;
  };
}

export interface LegacyRecoveryHostBridge {
  readonly runtimeId: string;
  readonly tenantId: string;
  readonly scopeId: 'default';
  assertExclusive(binding: {
    expectedSourceSnapshotSha256: string;
    sourceIdentitySha256: string;
  }): Promise<string>;
  lookupReceipt(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  attestSource(evidence: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  readCheckpoint(input: { connectionId: string; eventName: string; cursor: string }): Promise<boolean>;
}

export interface LegacyHostGapJournal {
  readonly tenantId: string;
  readonly sourceSnapshotSha256: string;
  readonly sourceIdentitySha256: string;
  readonly authorityEpoch: string | null;
  assertReady(): Promise<unknown>;
  beginPoll(input: {cursor: string; initialCursor?: string}): Promise<unknown>;
  validated(input: {cursor: string}): Promise<unknown>;
  confirmHostCheckpoint(input: {
    cursor: string;
    checkPersistedCheckpoint: (cursor: string) => Promise<boolean>;
  }): Promise<unknown>;
  block(): Promise<unknown>;
  status(): Promise<{
    schema: string;
    revision: number;
    state: 'ready' | 'polling' | 'checkpoint-required' | 'blocked';
    cursor: string | null;
  }>;
}

export function createLegacyRecoveryHostBridge(ports: LegacyRecoveryHostPorts): LegacyRecoveryHostBridge;

export function openLegacyHostGapJournal(options: {
  directory: string;
  mode: 'create' | 'open';
  tenantId: string;
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
  /** Strong host-generated epoch, mandatory when composing the generic bridge. */
  authorityEpoch?: string | null;
}): Promise<LegacyHostGapJournal>;

export interface LegacyRecoveryReceiptIdentity {
  receiptId: string;
  wakeId: string;
  triggerId: string;
  triggerVersion: string;
}

export interface LegacyRecoveryHostRehearsal {
  readonly status: 'runtime-neutral-offline-replay-rehearsal';
  readonly runtimeId: string;
  readonly tenantId: string;
  readonly authorityEpoch: string;
  readonly safeToResumeOrDeploy: false;
  readonly independentProviderCertified: false;
  readonly providerEvidenceLimitation: 'INDEPENDENT_PROVIDER_EVIDENCE_UNAVAILABLE';
  readonly historicalReceiptsReconciled: number;
  readonly historicalReceipts: readonly LegacyRecoveryReceiptIdentity[];
  readonly archivedEventIdsCount: number;
  readonly archivedEventIds: readonly string[];
  readonly legacyCursor: string;
  readonly sourceSnapshotSha256: string;
  readonly sourceIdentitySha256: string;
  readonly canonicalSourceDir: string;
  wrapConnection<T extends { request(method: string, params?: unknown): Promise<unknown> }>(
    connection: T
  ): T;
  acknowledgePersistedCheckpoint(input: {
    connectionId: string;
    eventName: string;
    cursor: string;
  }): Promise<unknown>;
  journalStatus(): ReturnType<LegacyHostGapJournal['status']>;
}

export function prepareLegacyHostRecovery(options: {
  host: LegacyRecoveryHostBridge;
  journal: LegacyHostGapJournal;
  sourceDir: string;
  declaredVersion?: '0.11.0';
  expectedSourceSnapshotSha256: string;
  sourceIdentitySha256: string;
}): Promise<LegacyRecoveryHostRehearsal>;

export interface LegacyOfflineResetActor {
  runtimeId: string;
  tenantId: string;
  scopeId?: 'default';
  ownerPrincipalId: string;
  authorityEpoch: string;
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
}

export interface LegacyOfflineResetApproval {
  mode: 'reset-and-recreate-paused';
  sourceVersion: '0.11.0';
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
  ownerPrincipalId: string;
  authorityEpoch: string;
  approvalId: string;
  acceptsHistoricalLoss: true;
  acceptsDowntime: true;
  backupVerifiedByHost: true;
}

export type LegacyOfflineResetEvidence =
  | {
      class: 'synthetic-host-declared';
      independentProviderCertified?: false;
    }
  | {
      class: 'independently-observed';
      observationId: string;
      observedLegacyCursor: string;
      observationDigest: string;
      independentProviderCertified?: false;
    };

export interface LegacyOfflineResetStatus {
  readonly schema: string;
  readonly revision: number;
  readonly disposition: 'open' | 'rolled-back-pre-effect';
  readonly safeToResumeOrDeploy: false;
  readonly independentProviderCertified: false;
  readonly effectGuarantee: 'idempotent-durable-receipt';
  readonly arbitrarySideEffectsExactlyOnce: false;
  readonly evidenceClass: 'synthetic-host-declared' | 'independently-observed';
  readonly limitations: readonly string[];
  readonly approvalId: string;
  readonly legacyCursor: string;
  readonly historicalReceiptsReconciled: number;
  readonly newReceiptCount: number;
  readonly historicalReplayCount: number;
  readonly archivedEventIdsSha256: string;
  readonly newReceipts: readonly (LegacyRecoveryReceiptIdentity & {
    eventId: string;
    outcome: 'pending' | 'confirmed' | 'unknown';
  })[];
}

export interface LegacyScopedWakeIdentity extends LegacyRecoveryReceiptIdentity {
  eventId: string;
}

/** Host-owned namespace and wake identity for a scoped durable lookup/effect. */
export type LegacyScopedEffectRequest = LegacyScopedWakeIdentity &
  LegacyOfflineResetActor & { scopeId: 'default' };

/** A durable row must expose its persisted binding, not echo the lookup. */
export type LegacyHostReceiptLookup =
  | { outcome: 'absent' | 'unknown' }
  | (LegacyScopedEffectRequest & { outcome: 'durable'; state: 'durable' });

export interface LegacyLiveAuthorityProof {
  exclusive: true;
  authorityEpoch: string;
  runtimeId: string;
  tenantId: string;
  ownerPrincipalId: string;
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
  scopeId?: 'default';
}

export interface LegacyOfflineResetContract {
  readonly runtimeId: string;
  readonly tenantId: string;
  readonly scopeId: 'default';
  readonly ownerPrincipalId: string;
  readonly authorityEpoch: string;
  readonly safeToResumeOrDeploy: false;
  readonly independentProviderCertified: false;
  status(): Promise<LegacyOfflineResetStatus>;
  observeHistoricalReplay(actor: LegacyOfflineResetActor & { eventId: string }): Promise<{
    additionalHostEffects: 0;
    disposition: string;
    eventId: string;
    independentProviderCertified: false;
    safeToResumeOrDeploy: false;
  }>;
  dispatchScopedEffect(actor: LegacyOfflineResetActor & LegacyScopedWakeIdentity & {
    hostEffectContract: 'idempotent-durable-receipt';
    assertLiveAuthority: () => Promise<LegacyLiveAuthorityProof>;
    lookupHostReceipt: (request: LegacyScopedEffectRequest) => Promise<LegacyHostReceiptLookup | null>;
    performHostEffect: (request: LegacyScopedEffectRequest) => Promise<void>;
  }): Promise<{
    outcome: 'confirmed';
    performed: boolean;
    additionalHostEffects: 0 | 1;
    eventId: string;
    triggerId: string;
    triggerVersion: string;
    wakeId: string;
    receiptId: string;
    effectGuarantee: 'idempotent-durable-receipt';
    arbitrarySideEffectsExactlyOnce: false;
    independentProviderCertified: false;
    safeToResumeOrDeploy: false;
  }>;
  rollbackPreEffect(actor: LegacyOfflineResetActor & { approvalId: string }): Promise<
    LegacyOfflineResetStatus & { additionalHostEffects: 0 }
  >;
  assertIndependentProviderCertification(): never;
}

export function openLegacyOfflineResetContract(options: {
  directory: string;
  mode: 'create' | 'open';
  runtimeId: string;
  tenantId: string;
  scopeId?: 'default';
  ownerPrincipalId: string;
  authorityEpoch: string;
  sourceSnapshotSha256: string;
  sourceIdentitySha256: string;
  legacyCursor: string;
  canonicalSourceDir: string;
  approval?: LegacyOfflineResetApproval;
  historicalReceipts?: readonly LegacyRecoveryReceiptIdentity[];
  archivedEventIds?: readonly string[];
  evidence?: LegacyOfflineResetEvidence;
}): Promise<LegacyOfflineResetContract>;

export function sealLegacyOfflineResetContract(options: {
  rehearsal: LegacyRecoveryHostRehearsal;
  directory: string;
  mode?: 'create' | 'open';
  ownerPrincipalId: string;
  approval?: LegacyOfflineResetApproval;
  evidence?: LegacyOfflineResetEvidence;
}): Promise<LegacyOfflineResetContract>;
