import {
  appendFile,
  mkdir,
  readFile,
  readdir,
  rename,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { mcpGapSnapshot } from '../../dist/src/composite/gapFingerprint.js';
import { safeMcpSourceArguments } from './mcp-safe-arguments.mjs';
import { validateHistoryWindowLimit } from './history-window.mjs';
import { assertJsonlPatternV2SignatureContract } from './pattern-v2-signature-contract.mjs';
import { assertWakeClaimGeneration } from './wake-claim-generation.mjs';
import {
  REFERENCE_STORE_CAPABILITIES,
} from './store-capabilities.mjs';
import {
  AuditChain,
  parseAuditRecord,
  parseCompositeTriggerDefinition,
  parseTriggerMatchRecord,
  parseDerivedEventRecord,
  McpEventOccurrenceSchema,
} from '../../dist/src/intelligenceProtocol/index.js';

export const DEFAULT_EVENT_SCOPE_ID = 'default';

export function normalizeEventScopeId(input = DEFAULT_EVENT_SCOPE_ID) {
  const scopeId = String(input ?? DEFAULT_EVENT_SCOPE_ID).trim();
  if (!scopeId) throw new Error('Event Intelligence scopeId must not be empty');
  if (scopeId.length > 240) {
    throw new Error('Event Intelligence scopeId must be at most 240 characters');
  }
  return scopeId;
}

function scopeDirectoryName(scopeId) {
  return Buffer.from(scopeId, 'utf8').toString('base64url');
}

function scopeIdFromDirectoryName(name) {
  try {
    return Buffer.from(name, 'base64url').toString('utf8');
  } catch {
    return null;
  }
}

function canonicalStateValue(value) {
  if (Array.isArray(value)) return value.map(canonicalStateValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonicalStateValue(value[key])]),
    );
  }
  return value;
}

function mcpClientStateKey(connectionId, eventName, args = {}) {
  return `${String(connectionId)}::${String(eventName)}::${JSON.stringify(canonicalStateValue(safeMcpSourceArguments(args)))}`;
}

async function readJsonLines(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return raw
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeJsonLinesAtomic(filePath, records) {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const content = records.length
    ? `${records.map((record) => JSON.stringify(record)).join('\n')}\n`
    : '';
  await writeFile(tempPath, content, 'utf8');
  await rename(tempPath, filePath);
}

export class PersistentEventStore {
  #queue = Promise.resolve();
  #wakes = [];
  #wakeDeliveries = new Map();
  #triggers = new Map();
  #triggerStates = new Map();
  #eventSources = new Map();
  #triggerMatchHistory = [];
  #triggerMatches = new Map();
  #mcpOccurrences = [];
  #mcpOccurrenceKeys = new Set();
  #mcpClientStates = new Map();
  #temporalDeadlines = new Map();
  #derivedEvents = new Map();
  #derivedContracts = new Map();
  #semanticDecisionCache = new Map();
  #partitionLeases = new Map();
  #auditChain = new AuditChain();
  #scopeStores = new Map();

  constructor(dataDir) {
    this.dataDir = dataDir;
    this.files = {
      wakes: path.join(dataDir, 'wakes.jsonl'),
      wakeDeliveries: path.join(dataDir, 'wake-deliveries.jsonl'),
      triggers: path.join(dataDir, 'triggers.jsonl'),
      triggerStates: path.join(dataDir, 'trigger-states.jsonl'),
      eventSources: path.join(dataDir, 'event-sources.jsonl'),
      triggerMatches: path.join(dataDir, 'trigger-matches.jsonl'),
      mcpOccurrences: path.join(dataDir, 'mcp-events.jsonl'),
      mcpClientStates: path.join(dataDir, 'mcp-client-states.jsonl'),
      temporalDeadlines: path.join(dataDir, 'temporal-deadlines.jsonl'),
      derivedEvents: path.join(dataDir, 'derived-events.jsonl'),
      derivedContracts: path.join(dataDir, 'derived-contracts.jsonl'),
      semanticDecisionCache: path.join(dataDir, 'semantic-decision-cache.jsonl'),
      partitionLeases: path.join(dataDir, 'partition-leases.jsonl'),
      audit: path.join(dataDir, 'audit.jsonl'),
    };
  }

  storeCapabilities() {
    return { ...REFERENCE_STORE_CAPABILITIES };
  }

  async forScope(scopeIdInput = DEFAULT_EVENT_SCOPE_ID) {
    const scopeId = normalizeEventScopeId(scopeIdInput);
    if (scopeId === DEFAULT_EVENT_SCOPE_ID) return this;

    const existing = this.#scopeStores.get(scopeId);
    if (existing) return existing;

    const scoped = new PersistentEventStore(
      path.join(this.dataDir, 'scopes', scopeDirectoryName(scopeId)),
    );
    await scoped.init();
    this.#scopeStores.set(scopeId, scoped);
    return scoped;
  }

  async listScopeIds() {
    const scopes = new Set([
      DEFAULT_EVENT_SCOPE_ID,
      ...this.#scopeStores.keys(),
    ]);
    try {
      const entries = await readdir(path.join(this.dataDir, 'scopes'), {
        withFileTypes: true,
      });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const scopeId = scopeIdFromDirectoryName(entry.name);
        if (scopeId) scopes.add(scopeId);
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    return [...scopes].sort();
  }

  async init() {
    await mkdir(this.dataDir, { recursive: true });

    const [
      wakes,
      wakeDeliveries,
      triggers,
      triggerStates,
      eventSources,
      triggerMatches,
      mcpOccurrences,
      mcpClientStates,
      temporalDeadlines,
      derivedEvents,
      derivedContracts,
      semanticDecisionCache,
      partitionLeases,
      audit,
    ] = await Promise.all([
      readJsonLines(this.files.wakes),
      readJsonLines(this.files.wakeDeliveries),
      readJsonLines(this.files.triggers),
      readJsonLines(this.files.triggerStates),
      readJsonLines(this.files.eventSources),
      readJsonLines(this.files.triggerMatches),
      readJsonLines(this.files.mcpOccurrences),
      readJsonLines(this.files.mcpClientStates),
      readJsonLines(this.files.temporalDeadlines),
      readJsonLines(this.files.derivedEvents),
      readJsonLines(this.files.derivedContracts),
      readJsonLines(this.files.semanticDecisionCache),
      readJsonLines(this.files.partitionLeases),
      readJsonLines(this.files.audit),
    ]);

    // This marker is independent of physical JSONL schema/Pattern AST v2.
    // Any unmarked persisted JSONL row is ambiguous legacy state: Pattern
    // candidates, source cursors, MCP occurrences, event sources, derived
    // contracts, partition leases and audit history cannot be adopted.
    // Check BEFORE writing a signature marker, hydrating candidates,
    // starting schedulers or mutating state. Invalid audit rows therefore
    // refuse here instead of after a marker write.
    await assertJsonlPatternV2SignatureContract(
      this.dataDir,
      triggers.length > 0 || triggerStates.length > 0 || triggerMatches.length > 0 ||
        temporalDeadlines.length > 0 || semanticDecisionCache.length > 0 ||
        wakes.length > 0 || wakeDeliveries.length > 0 ||
        derivedEvents.length > 0 || eventSources.length > 0 ||
        mcpOccurrences.length > 0 || mcpClientStates.length > 0 ||
        derivedContracts.length > 0 || partitionLeases.length > 0 ||
        audit.length > 0,
    );

    this.#wakes = wakes;

    this.#wakeDeliveries = new Map();
    for (const raw of wakeDeliveries) {
      if (!raw?.wakeId || !raw?.runtime || !raw?.matchId) continue;
      const status = [
        'pending',
        'claimed',
        'retry_pending',
        'delivered',
        'dead_letter',
      ].includes(raw.status)
        ? raw.status
        : 'pending';
      const record = {
        wakeId: String(raw.wakeId),
        matchId: raw.matchId ? String(raw.matchId) : '',
        triggerId: String(raw.triggerId || ''),
        // Legacy wake delivery rows without an actual producer version must
        // NOT silently become v1 during restore. The stdio owner guard must
        // refuse their evidence instead of authorizing whichever v1 exists.
        triggerVersion: typeof raw.triggerVersion === 'string' && raw.triggerVersion.trim()
          ? raw.triggerVersion : '',
        runtime: String(raw.runtime),
        status,
        attemptCount:
          Number.isInteger(raw.attemptCount) && raw.attemptCount >= 0
            ? raw.attemptCount
            : 0,
        nextAttemptAt: String(raw.nextAttemptAt || raw.updatedAt || new Date(0).toISOString()),
        leaseOwner: raw.leaseOwner ? String(raw.leaseOwner) : null,
        leaseUntil: raw.leaseUntil ? String(raw.leaseUntil) : null,
        runtimeReceiptId: raw.runtimeReceiptId ? String(raw.runtimeReceiptId) : null,
        lastError: raw.lastError ? String(raw.lastError) : null,
        createdAt: String(raw.createdAt || new Date(0).toISOString()),
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
      };
      this.#wakeDeliveries.set(record.wakeId, record);
    }

    this.#triggers = new Map();
    for (const raw of triggers) {
      const definition = parseCompositeTriggerDefinition(raw);
      this.#triggers.set(this.#triggerKey(definition), definition);
    }

    this.#triggerStates = new Map();
    for (const raw of triggerStates) {
      if (!raw?.triggerId || !raw?.version) continue;
      this.#triggerStates.set(
        `${raw.triggerId}@${raw.version}`,
        {
          triggerId: String(raw.triggerId),
          version: String(raw.version),
          status: ['active', 'paused', 'completed', 'expired', 'deleted'].includes(raw.status)
            ? raw.status
            : 'active',
          updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
          actor: raw.actor ?? null,
          owner: raw.owner ?? null,
          connectionIds: Array.isArray(raw.connectionIds)
            ? raw.connectionIds.map(String)
            : [],
          fireCount: Number.isInteger(raw.fireCount) && raw.fireCount >= 0
            ? raw.fireCount
            : 0,
          lastFiredAt: raw.lastFiredAt ? String(raw.lastFiredAt) : null,
          revision: Number.isInteger(raw.revision) && raw.revision >= 0
            ? raw.revision
            : 0,
        },
      );
    }

    this.#eventSources = new Map();
    for (const raw of eventSources) {
      if (!raw?.sourceId || !raw?.eventName || !raw?.connectionId) continue;
      this.#eventSources.set(String(raw.sourceId), {
        sourceId: String(raw.sourceId),
        connectionId: String(raw.connectionId),
        serverId: String(raw.serverId || raw.connectionId),
        eventName: String(raw.eventName),
        description: raw.description ? String(raw.description) : undefined,
        delivery: Array.isArray(raw.delivery) ? raw.delivery.map(String) : ['webhook'],
        inputSchema: raw.inputSchema && typeof raw.inputSchema === 'object' ? raw.inputSchema : undefined,
        payloadSchema: raw.payloadSchema && typeof raw.payloadSchema === 'object' ? raw.payloadSchema : undefined,
        enabled: raw.enabled !== false,
        experimental: raw.experimental !== false,
        metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : undefined,
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
      });
    }

    this.#triggerMatchHistory = [];
    this.#triggerMatches = new Map();
    for (const raw of triggerMatches) {
      const record = parseTriggerMatchRecord(raw);
      this.#triggerMatchHistory.push(record);
      this.#triggerMatches.set(record.matchId, record);
    }

    this.#mcpOccurrences = [];
    this.#mcpOccurrenceKeys = new Set();
    for (const raw of mcpOccurrences) {
      const record = {
        sequence: Number(raw.sequence),
        serverId: String(raw.serverId),
        subscriptionId: raw.subscriptionId ? String(raw.subscriptionId) : null,
        event: McpEventOccurrenceSchema.parse(raw.event),
      };
      if (!Number.isInteger(record.sequence) || record.sequence < 1) {
        throw new Error('Invalid persisted MCP event sequence');
      }
      this.#mcpOccurrences.push(record);
      this.#mcpOccurrenceKeys.add(
        `${record.serverId}:${record.subscriptionId ?? ''}:${record.event.eventId}`,
      );
    }
    this.#mcpOccurrences.sort((a, b) => a.sequence - b.sequence);

    this.#mcpClientStates = new Map();
    for (const raw of mcpClientStates) {
      if (!raw?.connectionId || !raw?.eventName) continue;
      const revision = raw.completenessRevision ?? 0;
      if (!Number.isSafeInteger(revision) || revision < 0) {
        throw new Error('Invalid persisted MCP completeness revision');
      }
      const state = {
        connectionId: String(raw.connectionId),
        serverId: String(raw.serverId || raw.connectionId),
        eventName: String(raw.eventName),
        arguments:
          raw.arguments && !Array.isArray(raw.arguments) && typeof raw.arguments === 'object'
            ? raw.arguments
            : {},
        subscriptionId: raw.subscriptionId ? String(raw.subscriptionId) : null,
        deliveryMode: raw.deliveryMode ? String(raw.deliveryMode) : 'poll',
        cursor: raw.cursor === null || raw.cursor === undefined
          ? null
          : String(raw.cursor),
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
        completenessRevision: revision,
        ...(raw.nextPollAt ? { nextPollAt: String(raw.nextPollAt) } : {}),
        ...(raw.lastEventAt ? { lastEventAt: String(raw.lastEventAt) } : {}),
        ...(raw.lastError ? { lastError: String(raw.lastError) } : {}),
        ...(['available','not_found'].includes(raw.sourceAvailability)
          ? {sourceAvailability:raw.sourceAvailability,
              ...(typeof raw.sourceAvailabilityObservedAt==='string'
                ? {sourceAvailabilityObservedAt:raw.sourceAvailabilityObservedAt}
                : {})}
          : {}),
        ...(typeof raw.truncated === 'boolean' ? { truncated: raw.truncated } : {}),
        gapUnresolved: raw.gapUnresolved === true ||
          (raw.gapUnresolved === undefined && raw.truncated === true),
        ...(typeof raw.gapDetectedAt === 'string'
          ? { gapDetectedAt: raw.gapDetectedAt } : {}),
        ...(typeof raw.reconciliationEvidenceId === 'string'
          ? { reconciliationEvidenceId: raw.reconciliationEvidenceId } : {}),
        ...(typeof raw.reconciledAt === 'string'
          ? { reconciledAt: raw.reconciledAt } : {}),
      };
      this.#mcpClientStates.set(
        mcpClientStateKey(
          state.connectionId,
          state.eventName,
          state.arguments,
        ),
        state,
      );
    }

    this.#temporalDeadlines = new Map();
    for (const raw of temporalDeadlines) {
      if (!raw?.deadlineId || !raw?.triggerId || !raw?.matchId || !raw?.conditionId) {
        continue;
      }
      const deadline = {
        deadlineId: String(raw.deadlineId),
        triggerId: String(raw.triggerId),
        triggerVersion: String(raw.triggerVersion || '1'),
        matchId: String(raw.matchId),
        conditionId: String(raw.conditionId),
        dueAt: String(raw.dueAt),
        status: ['pending', 'cancelled', 'fired'].includes(raw.status)
          ? raw.status
          : 'pending',
        createdAt: String(raw.createdAt || new Date(0).toISOString()),
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
      };
      this.#temporalDeadlines.set(deadline.deadlineId, deadline);
    }

    this.#derivedEvents = new Map();
    for (const raw of derivedEvents) {
      const record = parseDerivedEventRecord(raw);
      this.#derivedEvents.set(
        `${record.event.serverId ?? ''}::${record.event.sourceEventId}`,
        record,
      );
    }

    this.#derivedContracts = new Map();
    for (const raw of derivedContracts) {
      if (!raw?.eventName || !raw?.contractVersion || !raw?.schemaFingerprint) continue;
      const record = {
        eventName: String(raw.eventName),
        contractVersion: String(raw.contractVersion),
        payloadSchema: raw.payloadSchema && typeof raw.payloadSchema === 'object'
          ? raw.payloadSchema
          : {},
        schemaFingerprint: String(raw.schemaFingerprint),
        producers: Array.isArray(raw.producers)
          ? raw.producers.map((producer) => ({
              triggerId: String(producer.triggerId),
              triggerVersion: String(producer.triggerVersion),
            }))
          : [],
        createdAt: String(raw.createdAt || new Date(0).toISOString()),
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
      };
      this.#derivedContracts.set(
        `${record.eventName}@${record.contractVersion}`,
        record,
      );
    }

    this.#partitionLeases = new Map();
    for (const raw of partitionLeases) {
      if (!raw?.partitionKey) continue;
      const key = String(raw.partitionKey);
      if (raw.status === 'released') {
        this.#partitionLeases.delete(key);
        continue;
      }
      if (!raw.workerId || !raw.leaseUntil) continue;
      this.#partitionLeases.set(key, {
        partitionKey: key,
        workerId: String(raw.workerId),
        leaseUntil: String(raw.leaseUntil),
        updatedAt: String(raw.updatedAt || new Date(0).toISOString()),
        status: 'active',
      });
    }

    this.#semanticDecisionCache = new Map();
    for (const raw of semanticDecisionCache) {
      if (!raw?.key || !raw?.decision || typeof raw.decision !== 'object') {
        continue;
      }
      this.#semanticDecisionCache.set(String(raw.key), {
        key: String(raw.key),
        decision: raw.decision,
        createdAt: String(
          raw.createdAt || raw.updatedAt || new Date(0).toISOString()
        ),
        updatedAt: String(
          raw.updatedAt || raw.createdAt || new Date(0).toISOString()
        ),
      });
    }

    this.#auditChain = new AuditChain(audit.map(parseAuditRecord));

    if (!(await this.#auditChain.verify())) {
      throw new Error('Persistent audit chain verification failed');
    }

    return {
      wakes: wakes.length,
      wakeDeliveries: this.#wakeDeliveries.size,
      triggers: this.#triggers.size,
      triggerStates: this.#triggerStates.size,
      eventSources: this.#eventSources.size,
      triggerMatches: this.#triggerMatches.size,
      triggerMatchRevisions: this.#triggerMatchHistory.length,
      mcpOccurrences: this.#mcpOccurrences.length,
      mcpClientStates: this.#mcpClientStates.size,
      temporalDeadlines: this.#temporalDeadlines.size,
      derivedEvents: this.#derivedEvents.size,
      derivedContracts: this.#derivedContracts.size,
      semanticDecisionCache: this.#semanticDecisionCache.size,
      partitionLeases: this.#partitionLeases.size,
      audit: audit.length,
    };
  }

  async appendWake(record) {
    return this.#serialized(async () => {
      this.#wakes.push(record);
      await appendFile(this.files.wakes, `${JSON.stringify(record)}\n`, 'utf8');
      return record;
    });
  }

  getWakeDelivery(wakeId) {
    return this.#wakeDeliveries.get(String(wakeId)) ?? null;
  }

  listDueWakeDeliveries(nowIso = new Date().toISOString()) {
    const now = Date.parse(nowIso);
    return [...this.#wakeDeliveries.values()]
      .filter((record) => {
        if (record.status === 'pending' || record.status === 'retry_pending') {
          return Date.parse(record.nextAttemptAt) <= now;
        }
        if (record.status === 'claimed' && record.leaseUntil) {
          return Date.parse(record.leaseUntil) <= now;
        }
        if (record.status === 'delivered') {
          const latestWake = this.latestWake(record.wakeId);
          const wakeFinalized = latestWake?.status === 'delivered';
          const match = this.#triggerMatches.get(record.matchId);
          return !wakeFinalized || match?.status !== 'fired';
        }
        return false;
      })
      .sort((a, b) =>
        Date.parse(a.nextAttemptAt) - Date.parse(b.nextAttemptAt) ||
        a.wakeId.localeCompare(b.wakeId)
      );
  }

  async ensureWakeDelivery(input) {
    return this.#serialized(async () => {
      const wakeId = String(input.wakeId || '');
      const matchId = String(input.matchId || '');
      const runtime = String(input.runtime || '');
      // Keep old retry clients idempotent: once an authoritative delivery
      // already exists, its persisted version wins regardless of omitted
      // creation fields on an older caller's retry.
      const existing = this.#wakeDeliveries.get(wakeId);
      if (existing) return existing;
      const triggerVersion = typeof input.triggerVersion === 'string' &&
        input.triggerVersion.trim() ? input.triggerVersion : '';
      if (!wakeId || !matchId || !runtime || !triggerVersion) {
        throw new Error('Wake delivery requires wakeId, matchId, runtime and explicit triggerVersion');
      }

      const now = String(input.now ?? new Date().toISOString());
      const record = {
        wakeId,
        matchId,
        triggerId: String(input.triggerId || ''),
        triggerVersion,
        runtime,
        status: 'pending',
        attemptCount: 0,
        nextAttemptAt: now,
        leaseOwner: null,
        leaseUntil: null,
        runtimeReceiptId: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      this.#wakeDeliveries.set(wakeId, record);
      await appendFile(
        this.files.wakeDeliveries,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async claimWakeDelivery(wakeIdInput, {
    workerId,
    now = new Date().toISOString(),
    leaseMs = 30000,
  } = {}) {
    return this.#serialized(async () => {
      const wakeId = String(wakeIdInput || '');
      const owner = String(workerId || '');
      if (!wakeId || !owner) {
        throw new Error('Wake delivery claim requires wakeId and workerId');
      }
      const current = this.#wakeDeliveries.get(wakeId);
      if (!current) return null;
      if (current.status === 'delivered' || current.status === 'dead_letter') {
        return null;
      }

      const nowMs = Date.parse(now);
      const ready =
        (
          (current.status === 'pending' || current.status === 'retry_pending') &&
          Date.parse(current.nextAttemptAt) <= nowMs
        ) ||
        (
          current.status === 'claimed' &&
          current.leaseUntil &&
          Date.parse(current.leaseUntil) <= nowMs
        );
      if (!ready) return null;

      const record = {
        ...current,
        status: 'claimed',
        attemptCount: current.attemptCount + 1,
        leaseOwner: owner,
        leaseUntil: new Date(nowMs + Math.max(1000, Number(leaseMs) || 30000)).toISOString(),
        updatedAt: now,
      };
      this.#wakeDeliveries.set(wakeId, record);
      await appendFile(
        this.files.wakeDeliveries,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async completeWakeDelivery(wakeIdInput, {
    workerId,
    attemptCount,
    runtimeReceiptId,
    now = new Date().toISOString(),
  } = {}) {
    return this.#serialized(async () => {
      const wakeId = String(wakeIdInput || '');
      const current = this.#wakeDeliveries.get(wakeId);
      if (!current) return null;
      assertWakeClaimGeneration(current, {
        workerId, attemptCount, wakeId, allowDelivered: true,
      });
      if (current.status === 'delivered') return current;

      const record = {
        ...current,
        status: 'delivered',
        runtimeReceiptId: String(runtimeReceiptId || ''),
        leaseOwner: null,
        leaseUntil: null,
        nextAttemptAt: now,
        lastError: null,
        updatedAt: now,
      };
      this.#wakeDeliveries.set(wakeId, record);
      await appendFile(
        this.files.wakeDeliveries,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async failWakeDelivery(wakeIdInput, {
    workerId,
    attemptCount,
    error,
    now = new Date().toISOString(),
    maxAttempts = 5,
    nextAttemptAt = now,
  } = {}) {
    return this.#serialized(async () => {
      const wakeId = String(wakeIdInput || '');
      const current = this.#wakeDeliveries.get(wakeId);
      if (!current) return null;
      assertWakeClaimGeneration(current, { workerId, attemptCount, wakeId });

      const terminal = current.attemptCount >= Math.max(1, Number(maxAttempts) || 5);
      const record = {
        ...current,
        status: terminal ? 'dead_letter' : 'retry_pending',
        leaseOwner: null,
        leaseUntil: null,
        nextAttemptAt: terminal ? now : String(nextAttemptAt),
        lastError: error instanceof Error ? error.message : String(error || 'wake delivery failed'),
        updatedAt: now,
      };
      this.#wakeDeliveries.set(wakeId, record);
      await appendFile(
        this.files.wakeDeliveries,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async putTrigger(definitionInput) {
    return this.#serialized(async () => {
      const parsed = parseCompositeTriggerDefinition(definitionInput);
      // A clause's MCP identity may contain z.unknown() nested values.
      // Validate them as safe JSON, and sever input/returned references
      // before the definition can govern negative CEP gap matching.
      const definition = structuredClone({
        ...parsed,
        clauses: parsed.clauses.map((clause) => ({
          ...clause,
          arguments: safeMcpSourceArguments(clause.arguments),
        })),
      });
      const key = this.#triggerKey(definition);
      if (this.#triggers.has(key)) {
        const error = new Error(
          `Trigger ${definition.triggerId}@${definition.version} already exists`,
        );
        error.code = 'TRIGGER_ALREADY_EXISTS';
        throw error;
      }
      this.#triggers.set(key, definition);
      await appendFile(
        this.files.triggers,
        `${JSON.stringify(definition)}\n`,
        'utf8',
      );
      return structuredClone(definition);
    });
  }

  getTrigger(triggerId, version) {
    const record = this.#triggers.get(String(triggerId) + '@' + String(version));
    return record ? structuredClone(record) : null;
  }

  listTriggers() {
    return [...this.#triggers.values()].map((definition) =>
      structuredClone(definition));
  }

  getTriggerState(triggerId, version) {
    return this.#triggerStates.get(`${triggerId}@${version}`) ?? {
      triggerId,
      version,
      status: 'active',
      updatedAt: null,
      actor: null,
      owner: null,
      connectionIds: [],
      fireCount: 0,
      lastFiredAt: null,
      revision: 0,
    };
  }

  async setTriggerState(
    triggerId,
    version,
    status,
    actor = null,
    metadata = {},
  ) {
    return this.#serialized(async () => {
      const key = `${triggerId}@${version}`;
      const previous = this.#triggerStates.get(key);
      const allowedStatuses = new Set([
        'active',
        'paused',
        'completed',
        'expired',
        'deleted',
      ]);
      if (!allowedStatuses.has(status)) {
        throw new Error(`Invalid trigger lifecycle status: ${status}`);
      }
      const next = {
        triggerId: String(triggerId),
        version: String(version),
        status,
        updatedAt: new Date().toISOString(),
        actor,
        owner: metadata.owner ?? previous?.owner ?? null,
        connectionIds: Array.isArray(metadata.connectionIds)
          ? metadata.connectionIds.map(String)
          : previous?.connectionIds ?? [],
        fireCount: Number.isInteger(metadata.fireCount)
          ? metadata.fireCount
          : previous?.fireCount ?? 0,
        lastFiredAt: metadata.lastFiredAt !== undefined
          ? metadata.lastFiredAt
          : previous?.lastFiredAt ?? null,
        revision: (previous?.revision ?? 0) + 1,
      };
      this.#triggerStates.set(`${next.triggerId}@${next.version}`, next);
      await appendFile(
        this.files.triggerStates,
        `${JSON.stringify(next)}\n`,
        'utf8',
      );
      return next;
    });
  }

  listTriggerStates() {
    return [...this.#triggerStates.values()];
  }

  async putEventSource(input) {
    return this.#serialized(async () => {
      const source = {
        sourceId: String(input.sourceId),
        connectionId: String(input.connectionId),
        serverId: String(input.serverId || input.connectionId),
        eventName: String(input.eventName),
        ...(input.description ? { description: String(input.description) } : {}),
        delivery: Array.isArray(input.delivery) && input.delivery.length
          ? input.delivery.map(String)
          : ['webhook'],
        ...(input.inputSchema && typeof input.inputSchema === 'object'
          ? { inputSchema: input.inputSchema }
          : {}),
        ...(input.payloadSchema && typeof input.payloadSchema === 'object'
          ? { payloadSchema: input.payloadSchema }
          : {}),
        enabled: input.enabled !== false,
        experimental: input.experimental !== false,
        ...(input.metadata && typeof input.metadata === 'object'
          ? { metadata: input.metadata }
          : {}),
        updatedAt: new Date().toISOString(),
      };
      if (!source.sourceId || !source.connectionId || !source.eventName) {
        throw new Error('event source requires sourceId, connectionId, eventName');
      }
      this.#eventSources.set(source.sourceId, source);
      await appendFile(
        this.files.eventSources,
        `${JSON.stringify(source)}\n`,
        'utf8',
      );
      return source;
    });
  }

  listEventSources({ connectionIds, enabledOnly = false } = {}) {
    const ids = Array.isArray(connectionIds) && connectionIds.length
      ? new Set(connectionIds.map(String))
      : null;
    return [...this.#eventSources.values()]
      .filter((source) => !ids || ids.has(source.connectionId))
      .filter((source) => !enabledOnly || source.enabled !== false);
  }

  getMcpGapStateAndSnapshot() {
    const states=this.listMcpClientStates();
    return { states, snapshot:mcpGapSnapshot(states) };
  }

  async appendTriggerMatchIfMcpGapUnchanged(recordInput, expectedSnapshot, expectedBuffer) {
    return this.#serialized(async()=>{
      // A single serialized write fences BOTH delivery completeness and the
      // exact source-event buffer that the candidate was evaluated against.
      if(mcpGapSnapshot(this.listMcpClientStates())!==expectedSnapshot) {
        return false;
      }
      const current=this.#triggerMatches.get(expectedBuffer.matchId);
      if(!current ||
          JSON.stringify(parseTriggerMatchRecord(current)) !==
          JSON.stringify(parseTriggerMatchRecord(expectedBuffer))) {
        return false;
      }
      const record=parseTriggerMatchRecord(recordInput);
      this.#triggerMatchHistory.push(record);
      this.#triggerMatches.set(record.matchId,record);
      await appendFile(this.files.triggerMatches,
        `${JSON.stringify(record)}\n`,'utf8');
      return true;
    });
  }

  async appendTriggerMatch(recordInput) {
    return this.#serialized(async () => {
      const record = parseTriggerMatchRecord(recordInput);
      this.#triggerMatchHistory.push(record);
      this.#triggerMatches.set(record.matchId, record);
      await appendFile(
        this.files.triggerMatches,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async compareAndAppendTriggerMatch(
    recordInput,
    { expectedStatuses = [] } = {},
  ) {
    return this.#serialized(async () => {
      const record = parseTriggerMatchRecord(recordInput);
      const current = this.#triggerMatches.get(record.matchId) ?? null;
      const expected = new Set(expectedStatuses.map(String));
      if (!current || !expected.has(current.status)) {
        return { applied: false, record: current };
      }
      this.#triggerMatchHistory.push(record);
      this.#triggerMatches.set(record.matchId, record);
      await appendFile(
        this.files.triggerMatches,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return { applied: true, record };
    });
  }

  /** JSONL reference store's in-memory current-match index. */
  getBoundedInspectionMatch({triggerId,version,matchId=null,
    maxRowBytes=65536}={}) {
    if(typeof triggerId!=='string'||!triggerId||
       typeof version!=='string'||!version||
       (matchId!==null&&(typeof matchId!=='string'||!matchId))||
       !Number.isSafeInteger(maxRowBytes) ||
       maxRowBytes<1024 || maxRowBytes>131072) {
      throw new RangeError('Invalid bounded match inspection');
    }
    const record=matchId ? this.#triggerMatches.get(matchId) :
      this.getLatestTriggerMatch(triggerId,version);
    if(!record || record.triggerId!==triggerId ||
        record.triggerVersion!==version ||
        (matchId!==null&&record.matchId!==matchId)) return null;
    if(Buffer.byteLength(JSON.stringify(record),'utf8')>maxRowBytes){
      const error=new Error('Selected match exceeds inspection byte budget');
      error.code='EVENT_INTELLIGENCE_INSPECTION_BUDGET_EXCEEDED';
      throw error;
    }
    return record;
  }

  getTriggerMatch(matchId) {
    return this.#triggerMatches.get(String(matchId)) ?? null;
  }

  /** In-memory reference-store selector; no full result array is materialized. */
  getLatestTriggerMatch(triggerId, version) {
    let best = null;
    const rank = (record) => {
      if (record.status === 'fired') return 5;
      if (record.status === 'emitted') return 4;
      if (record.status === 'matched') return 3;
      if (record.status === 'partial' && record.patternState?.role === 'match') return 2;
      if (record.status === 'partial') return 1;
      return 0;
    };
    for (const record of this.#triggerMatches.values()) {
      if (record.triggerId !== triggerId || record.triggerVersion !== version) continue;
      if (!best ||
          Date.parse(record.updatedAt) > Date.parse(best.updatedAt) ||
          (Date.parse(record.updatedAt) === Date.parse(best.updatedAt) &&
           rank(record) > rank(best))) best = record;
    }
    return best;
  }

  listTriggerMatches(triggerId) {
    return [...this.#triggerMatches.values()]
      .filter((record) => !triggerId || record.triggerId === triggerId);
  }

  listTriggerMatchHistory(matchId) {
    return this.#triggerMatchHistory
      .filter((record) => !matchId || record.matchId === matchId);
  }

  /**
   * Bounded projection from the already materialized JSONL reference store.
   * Does not claim disk-level pagination or shared-state behavior.
   */
  getRecentTriggerMatchHistory(matchId, { limit = 100 } = {}) {
    const safeLimit = validateHistoryWindowLimit(limit);
    const matches = this.#triggerMatchHistory
      .filter((record) => record.matchId === String(matchId));
    return {
      records: matches.slice(-safeLimit),
      hasMore: matches.length > safeLimit,
      limit: safeLimit,
    };
  }

  async appendMcpOccurrence(serverId, eventInput, subscriptionIdInput = null) {
    return this.#serialized(async () => {
      const event = McpEventOccurrenceSchema.parse(eventInput);
      const subscriptionId =
        subscriptionIdInput === null || subscriptionIdInput === undefined
          ? null
          : String(subscriptionIdInput);
      const key =
        `${serverId}:${subscriptionId ?? ''}:${event.eventId}`;
      const existing = this.#mcpOccurrences.find(
        (record) =>
          record.serverId === serverId &&
          (record.subscriptionId ?? null) === subscriptionId &&
          record.event.eventId === event.eventId,
      );
      if (this.#mcpOccurrenceKeys.has(key)) {
        return {
          accepted: false,
          sequence: existing?.sequence ?? null,
          event: existing?.event ?? event,
        };
      }

      const sequence = this.latestMcpEventSequence() + 1;
      const record = {
        sequence,
        serverId,
        subscriptionId,
        event,
      };
      this.#mcpOccurrenceKeys.add(key);
      this.#mcpOccurrences.push(record);
      await appendFile(
        this.files.mcpOccurrences,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return { accepted: true, sequence, event };
    });
  }

  latestMcpEventSequence() {
    return this.#mcpOccurrences.at(-1)?.sequence ?? 0;
  }

  listMcpOccurrencesAfter(sequence) {
    return this.#mcpOccurrences
      .filter((record) => record.sequence > sequence)
      .map((record) => ({
        sequence: record.sequence,
        serverId: record.serverId,
        subscriptionId: record.subscriptionId ?? null,
        event: {
          ...record.event,
          data: { ...record.event.data },
        },
      }));
  }

  getLatestTriggerEvaluationAudit(matchId) {
    const chain=this.#auditChain.list();
    for(let i=chain.length-1;i>=0;i--){
      const audit=chain[i];
      if(audit.entityType==='trigger_match' && audit.entityId===matchId) return audit;
    }
    return null;
  }

  async getInspectionFact({triggerId,triggerVersion,matchId=null}={}) {
    const {persistedGapInspectionFact} = await import('./inspection-persisted-mcp-gap.mjs');
    return persistedGapInspectionFact(this,{triggerId,triggerVersion,matchId});
  }

  getMcpClientState(connectionId, eventName, args = {}) {
    const state = this.#mcpClientStates.get(
      mcpClientStateKey(connectionId, eventName, args),
    );
    // Never expose the materialized JSONL record: a host must not be able
    // to clear gapUnresolved or forge its revision without a store write.
    return state ? structuredClone(state) : null;
  }

  listMcpClientStates(connectionId) {
    return [...this.#mcpClientStates.values()]
      .filter((state) =>
        !connectionId || state.connectionId === String(connectionId)
      )
      .map((state) => structuredClone(state));
  }

  async putMcpClientState(input) {
    return this.#serialized(async () => {
      const connectionId = String(input.connectionId || '');
      const eventName = String(input.eventName || '');
      if (!connectionId || !eventName) {
        throw new Error('MCP client state requires connectionId and eventName');
      }
      // Snapshot identity before looking up or writing any gap state.
      // Proxies, typed arrays, SharedArrayBuffer and non-JSON values are
      // rejected rather than aliased into the in-memory completeness index.
      const args = safeMcpSourceArguments(input.arguments);
      const previous = this.getMcpClientState(connectionId, eventName, args);
      const priorRevision = previous?.completenessRevision ?? 0;
      if (!Number.isSafeInteger(priorRevision) ||
          priorRevision < 0 ||
          priorRevision === Number.MAX_SAFE_INTEGER) {
        throw new Error('Invalid or exhausted MCP completeness revision');
      }
      if (input.gapReconciled === true) {
        if (typeof input.reconciliationEvidenceId !== 'string' ||
            !input.reconciliationEvidenceId.trim()) {
          throw new Error('Gap reconciliation requires host evidence ID');
        }
        if (!Number.isSafeInteger(input.expectedCompletenessRevision) ||
            input.expectedCompletenessRevision < 0) {
          throw new Error('Gap reconciliation requires expected completeness revision');
        }
        // The serialized queue guarantees CAS even during concurrent polls.
        if (input.expectedCompletenessRevision !== priorRevision) {
          const error = new Error('Gap reconciliation completeness revision conflict');
          error.code = 'MCP_EVENTS_GAP_REVISION_CONFLICT';
          throw error;
        }
        if (previous?.gapUnresolved !== true &&
            previous?.truncated !== true) {
          throw new Error('Gap reconciliation requires an unresolved gap');
        }
      }
      const state = {
        connectionId,
        serverId: String(input.serverId || previous?.serverId || connectionId),
        eventName,
        arguments: args,
        subscriptionId:
          input.subscriptionId
            ? String(input.subscriptionId)
            : previous?.subscriptionId ?? null,
        deliveryMode: String(input.deliveryMode || previous?.deliveryMode || 'poll'),
        cursor: input.cursor === null || input.cursor === undefined
          ? null
          : String(input.cursor),
        updatedAt: new Date().toISOString(),
        // Never trust a caller-supplied revision. A -> gap -> reconciled A
        // must differ even if all boolean completeness fields match again.
        completenessRevision: priorRevision + 1,
        // A later healthy poll page cannot prove that skipped earlier
        // events were replayed. Retain the gap until an explicit
        // host-owned reconciliation (never an untrusted producer hint).
        gapUnresolved: input.gapReconciled === true ? false :
          input.truncated === true ||
          input.gapUnresolved === true ||
          previous?.gapUnresolved === true ||
          previous?.truncated === true,
        ...(input.gapReconciled === true
          ? { reconciliationEvidenceId: input.reconciliationEvidenceId,
              reconciledAt: new Date().toISOString() }
          : {}),
        ...((input.truncated === true || input.gapUnresolved === true ||
          previous?.gapUnresolved === true || previous?.truncated === true)
          ? { gapDetectedAt: previous?.gapDetectedAt ??
              (typeof input.gapDetectedAt === 'string'
                ? input.gapDetectedAt : new Date().toISOString()) }
          : {}),
        ...(input.nextPollAt || previous?.nextPollAt
          ? { nextPollAt: String(input.nextPollAt || previous.nextPollAt) }
          : {}),
        ...(input.lastEventAt || previous?.lastEventAt
          ? { lastEventAt: String(input.lastEventAt || previous.lastEventAt) }
          : {}),
        // Accepted only from a host-owned validated terminal MCP poll.
        // This is per-subscription not_found, NOT global network outage.
        ...(['available','not_found'].includes(input.sourceAvailability)
          ? {sourceAvailability:input.sourceAvailability,
              sourceAvailabilityObservedAt:new Date().toISOString()}
          : ['available','not_found'].includes(previous?.sourceAvailability)
            ? {sourceAvailability:previous.sourceAvailability,
                sourceAvailabilityObservedAt:previous.sourceAvailabilityObservedAt}
            : {}),
        ...(input.lastError
          ? { lastError: String(input.lastError) }
          : {}),
        ...(input.gapReconciled === true
          ? { truncated: false }
          : typeof input.truncated === 'boolean'
            ? { truncated: input.truncated }
          : typeof previous?.truncated === 'boolean'
            ? { truncated: previous.truncated }
            : {}),
      };
      // Clone both at the write boundary and at the read boundary.
      // Nested input arguments and returned records must never alias the
      // mutable in-memory source used by the gap/revision finality fence.
      const stored = structuredClone(state);
      this.#mcpClientStates.set(
        mcpClientStateKey(connectionId, eventName, args),
        stored,
      );
      await appendFile(
        this.files.mcpClientStates,
        `${JSON.stringify(stored)}\n`,
        'utf8',
      );
      return structuredClone(stored);
    });
  }

  getTemporalDeadline(deadlineId) {
    return this.#temporalDeadlines.get(String(deadlineId)) ?? null;
  }

  listTemporalDeadlines({ triggerId, matchId, status } = {}) {
    return [...this.#temporalDeadlines.values()]
      .filter((deadline) => !triggerId || deadline.triggerId === String(triggerId))
      .filter((deadline) => !matchId || deadline.matchId === String(matchId))
      .filter((deadline) => !status || deadline.status === String(status));
  }

  listDueTemporalDeadlines(nowIso) {
    const now = Date.parse(nowIso);
    return this.listTemporalDeadlines({ status: 'pending' })
      .filter((deadline) => Date.parse(deadline.dueAt) <= now)
      .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }

  async putTemporalDeadline(input) {
    return this.#serialized(async () => {
      const deadlineId = String(input.deadlineId || '');
      if (!deadlineId || !input.triggerId || !input.matchId || !input.conditionId) {
        throw new Error('Temporal deadline requires deadlineId, triggerId, matchId and conditionId');
      }
      const existing = this.#temporalDeadlines.get(deadlineId);
      const now = new Date().toISOString();
      const deadline = {
        deadlineId,
        triggerId: String(input.triggerId),
        triggerVersion: String(input.triggerVersion || '1'),
        matchId: String(input.matchId),
        conditionId: String(input.conditionId),
        dueAt: String(input.dueAt),
        status: ['pending', 'cancelled', 'fired'].includes(input.status)
          ? input.status
          : existing?.status || 'pending',
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      };
      if (!Number.isFinite(Date.parse(deadline.dueAt))) {
        throw new Error('Temporal deadline dueAt must be an ISO timestamp');
      }
      this.#temporalDeadlines.set(deadlineId, deadline);
      await appendFile(
        this.files.temporalDeadlines,
        `${JSON.stringify(deadline)}\n`,
        'utf8',
      );
      return deadline;
    });
  }

  async setTemporalDeadlineStatus(deadlineId, status) {
    const existing = this.getTemporalDeadline(deadlineId);
    if (!existing) return null;
    return this.putTemporalDeadline({
      ...existing,
      status,
    });
  }

  getDerivedContract(eventName, contractVersion) {
    return this.#derivedContracts.get(
      `${String(eventName)}@${String(contractVersion)}`,
    ) ?? null;
  }

  listDerivedContracts(eventName) {
    return [...this.#derivedContracts.values()]
      .filter((record) => !eventName || record.eventName === String(eventName))
      .sort((a, b) =>
        a.eventName.localeCompare(b.eventName) ||
        a.contractVersion.localeCompare(b.contractVersion, undefined, { numeric: true })
      );
  }

  async putDerivedContract(recordInput) {
    return this.#serialized(async () => {
      const key =
        `${String(recordInput.eventName)}@${String(recordInput.contractVersion)}`;
      const existing = this.#derivedContracts.get(key);
      const record = {
        eventName: String(recordInput.eventName),
        contractVersion: String(recordInput.contractVersion),
        payloadSchema:
          recordInput.payloadSchema && typeof recordInput.payloadSchema === 'object'
            ? recordInput.payloadSchema
            : {},
        schemaFingerprint: String(recordInput.schemaFingerprint),
        producers: Array.isArray(recordInput.producers)
          ? recordInput.producers.map((producer) => ({
              triggerId: String(producer.triggerId),
              triggerVersion: String(producer.triggerVersion),
            }))
          : existing?.producers ?? [],
        createdAt: existing?.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.#derivedContracts.set(key, record);
      await appendFile(
        this.files.derivedContracts,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  getDerivedEvent(sourceEventId, serverId = 'event-intelligence:derived') {
    return this.#derivedEvents.get(
      `${String(serverId)}::${String(sourceEventId)}`,
    ) ?? null;
  }

  inspectionWindow(kind,matchId,{limit=50,maxRowBytes=16384}={}) {
    if(!['derived_event','temporal_deadline'].includes(kind) ||
        typeof matchId!=='string' || !matchId ||
        !Number.isSafeInteger(limit) || limit<1 || limit>100 ||
        !Number.isSafeInteger(maxRowBytes) || maxRowBytes<1024 || maxRowBytes>32768) {
      throw new RangeError('Invalid bounded inspection window');
    }
    const source=kind==='derived_event'?this.#derivedEvents.values():this.#temporalDeadlines.values();
    const records=[];
    for(const row of source) {
      if(row.matchId!==matchId)continue;
      if(Buffer.byteLength(JSON.stringify(row),'utf8')>maxRowBytes){
        const error=new Error('Inspection persisted row exceeds byte budget');
        error.code='EVENT_INTELLIGENCE_INSPECTION_BUDGET_EXCEEDED';
        throw error;
      }
      records.push(row);
      if(records.length>limit)break;
    }
    return {records:records.slice(0,limit),hasMore:records.length>limit,limit};
  }

  getBoundedInspectionDeadlines(matchId,opts) {
    return this.inspectionWindow('temporal_deadline',matchId,opts);
  }

  getBoundedInspectionDerivedEvents(matchId,opts) {
    return this.inspectionWindow('derived_event',matchId,opts);
  }

  listDerivedEvents({ triggerId, matchId, name } = {}) {
    return [...this.#derivedEvents.values()]
      .filter((record) => !triggerId || record.triggerId === String(triggerId))
      .filter((record) => !matchId || record.matchId === String(matchId))
      .filter((record) => !name || record.event.name === String(name));
  }

  async appendDerivedEvent(recordInput) {
    return this.#serialized(async () => {
      const record = parseDerivedEventRecord(recordInput);
      const key =
        `${record.event.serverId ?? ''}::${record.event.sourceEventId}`;
      const existing = this.#derivedEvents.get(key);
      if (existing) {
        return {
          accepted: false,
          record: existing,
        };
      }
      this.#derivedEvents.set(key, record);
      await appendFile(
        this.files.derivedEvents,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return {
        accepted: true,
        record,
      };
    });
  }

  getPartitionLease(partitionKeyInput) {
    return this.#partitionLeases.get(String(partitionKeyInput || '')) ?? null;
  }

  async claimPartitionLease(partitionKeyInput, {
    workerId,
    now = new Date().toISOString(),
    leaseMs = 30000,
  } = {}) {
    return this.#serialized(async () => {
      const partitionKey = String(partitionKeyInput || '').trim();
      const owner = String(workerId || '').trim();
      if (!partitionKey || !owner) {
        throw new Error('Partition lease requires partitionKey and workerId');
      }
      const nowMs = Date.parse(now);
      const current = this.#partitionLeases.get(partitionKey);
      if (
        current &&
        current.workerId !== owner &&
        Date.parse(current.leaseUntil) > nowMs
      ) {
        return null;
      }
      const record = {
        partitionKey,
        workerId: owner,
        leaseUntil: new Date(
          nowMs + Math.max(1000, Number(leaseMs) || 30000),
        ).toISOString(),
        updatedAt: now,
        status: 'active',
      };
      this.#partitionLeases.set(partitionKey, record);
      await appendFile(
        this.files.partitionLeases,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async renewPartitionLease(partitionKeyInput, {
    workerId,
    now = new Date().toISOString(),
    leaseMs = 30000,
  } = {}) {
    return this.#serialized(async () => {
      const partitionKey = String(partitionKeyInput || '').trim();
      const owner = String(workerId || '').trim();
      const current = this.#partitionLeases.get(partitionKey);
      if (!current || current.workerId !== owner) return null;
      const record = {
        ...current,
        leaseUntil: new Date(
          Date.parse(now) + Math.max(1000, Number(leaseMs) || 30000),
        ).toISOString(),
        updatedAt: now,
      };
      this.#partitionLeases.set(partitionKey, record);
      await appendFile(
        this.files.partitionLeases,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  async releasePartitionLease(partitionKeyInput, {
    workerId,
    now = new Date().toISOString(),
  } = {}) {
    return this.#serialized(async () => {
      const partitionKey = String(partitionKeyInput || '').trim();
      const owner = String(workerId || '').trim();
      const current = this.#partitionLeases.get(partitionKey);
      if (!current || current.workerId !== owner) return false;
      this.#partitionLeases.delete(partitionKey);
      await appendFile(
        this.files.partitionLeases,
        `${JSON.stringify({
          partitionKey,
          workerId: owner,
          status: 'released',
          updatedAt: now,
        })}\n`,
        'utf8',
      );
      return true;
    });
  }

  async compactMutableState() {
    return this.#serialized(async () => {
      const snapshots = [
        [this.files.wakeDeliveries, [...this.#wakeDeliveries.values()]],
        [this.files.triggerStates, [...this.#triggerStates.values()]],
        [this.files.eventSources, [...this.#eventSources.values()]],
        [this.files.mcpClientStates, [...this.#mcpClientStates.values()]],
        [this.files.temporalDeadlines, [...this.#temporalDeadlines.values()]],
        [this.files.derivedContracts, [...this.#derivedContracts.values()]],
        [this.files.semanticDecisionCache, [...this.#semanticDecisionCache.values()]],
        [this.files.partitionLeases, [...this.#partitionLeases.values()]],
      ];
      for (const [filePath, records] of snapshots) {
        await writeJsonLinesAtomic(filePath, records);
      }
      return {
        ok: true,
        compacted: snapshots.map(([filePath, records]) => ({
          file: path.basename(filePath),
          records: records.length,
        })),
      };
    });
  }

  getSemanticDecisionCache(keyInput) {
    const record = this.#semanticDecisionCache.get(
      String(keyInput || '')
    );
    return record?.decision ?? null;
  }

  async putSemanticDecisionCache(keyInput, decision) {
    return this.#serialized(async () => {
      const key = String(keyInput || '').trim();
      if (!key || !decision || typeof decision !== 'object') {
        throw new Error(
          'Semantic decision cache requires key and decision'
        );
      }
      const previous = this.#semanticDecisionCache.get(key);
      const now = new Date().toISOString();
      const record = {
        key,
        decision,
        createdAt: previous?.createdAt ?? now,
        updatedAt: now,
      };
      this.#semanticDecisionCache.set(key, record);
      await appendFile(
        this.files.semanticDecisionCache,
        `${JSON.stringify(record)}\n`,
        'utf8',
      );
      return record;
    });
  }

  semanticDecisionCacheSize() {
    return this.#semanticDecisionCache.size;
  }

  async appendAudit(input) {
    return this.#serialized(async () => {
      const record = await this.#auditChain.append(input);
      await appendFile(this.files.audit, `${JSON.stringify(record)}\n`, 'utf8');
      return record;
    });
  }

  listAudit({ traceId, afterSequence = -1 } = {}) {
    return this.#auditChain
      .list()
      .filter((record) => record.sequence > afterSequence)
      .filter((record) => !traceId || record.traceId === traceId);
  }

  trace(traceId) {
    return {
      wakes: this.#wakes.filter((record) => record.traceId === traceId),
      triggerMatches: this.listTriggerMatches().filter((record) =>
        record.sourceEvents.some((event) => event.traceId === traceId),
      ),
      audit: this.listAudit({ traceId }),
    };
  }

  latestWake(wakeId) {
    return [...this.#wakes].reverse().find((wake) => wake.wakeId === wakeId) ?? null;
  }

  auditLength() {
    return this.#auditChain.list().length;
  }

  async verifyAudit() {
    return this.#auditChain.verify();
  }

  async drain() {
    await this.#queue;
    const scoped = [...this.#scopeStores.values()];
    await Promise.all(scoped.map((store) =>
      typeof store.drain === 'function' ? store.drain() : undefined
    ));
  }

  async close() {
    await this.drain();
  }

  #triggerKey(definition) {
    return `${definition.triggerId}@${definition.version}`;
  }

  #serialized(operation) {
    const task = this.#queue.then(operation);
    this.#queue = task.then(
      () => undefined,
      () => undefined,
    );
    return task;
  }
}
