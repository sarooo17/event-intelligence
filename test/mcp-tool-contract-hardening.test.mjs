import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  OPERATION_MANIFEST,
  operationNamesForSurface,
} from '../scripts/lib/operation-manifest.mjs';

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const PROTOCOL_VERSION = '2026-07-28';
const ENVELOPE = Object.freeze({
  'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
});

const READ_TOOL_ORDER = Object.freeze([
  'event_sources_list',
  'trigger_language_describe',
  'trigger_plan',
  'trigger_list',
  'trigger_inspect',
  'trigger_simulate',
  'derived_contracts_list',
  'wake_hydrate',
  'runtime_status',
]);

const WRITE_TOOL_ORDER = Object.freeze([
  ...READ_TOOL_ORDER,
  'trigger_create',
  'trigger_pause',
  'trigger_resume',
  'trigger_delete',
  'trigger_update',
]);

const STACK_LEAK = /(?:\n\s+at\s+\S+|mcp-stdio-server\.mjs|mcp-stdio\.mjs|node:internal\/)/;

function serverEnv(dataDir, writeEnabled) {
  return {
    ...process.env,
    DATA_DIR: dataDir,
    MCP_WRITE_ENABLED: writeEnabled ? 'true' : 'false',
    MCP_OWNER_ID: 'test-user',
    MCP_ACTOR_ID: 'test-agent',
    RUNTIME_WAKE_TARGETS_JSON: '{}',
    TYPESAFE_API_KEY: '',
  };
}

function processExists(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(predicate, timeoutMs, label) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(label);
}

function assertNoStackLeak(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  assert.doesNotMatch(text, STACK_LEAK, label + ' leaked a stack trace');
}

function assertStructuredToolError(result, label) {
  assert.equal(result.isError, true, label + ' must fail closed');
  assert.equal(Array.isArray(result.content), true, label + ' missing content');
  assert.equal(result.content[0]?.type, 'text', label + ' missing text content');
  assert.equal(typeof result.content[0].text, 'string');
  assert.ok(result.content[0].text.length > 0, label + ' empty error text');
  assertNoStackLeak(result, label);
}

async function connect({ writeEnabled = false } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'ei-mcp-hardening-'));
  const client = new Client(
    { name: 'event-intelligence-hardening-test', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: PROTOCOL_VERSION } } },
  );
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['bin/mcp-event-intelligence.mjs', 'mcp'],
    cwd: rootDir,
    env: serverEnv(dataDir, writeEnabled),
    stderr: 'pipe',
  });
  await client.connect(transport);
  return {
    client,
    transport,
    dataDir,
    pid: transport.pid,
    async close() {
      const pid = transport.pid;
      await client.close();
      if (pid) {
        await waitFor(
          () => !processExists(pid),
          4000,
          'MCP stdio child ' + pid + ' lingered after client close',
        );
      }
      await rm(dataDir, { recursive: true, force: true });
      await assert.rejects(() => stat(dataDir), { code: 'ENOENT' });
    },
  };
}

async function callAllowingProtocolError(client, params) {
  try {
    return { kind: 'result', result: await client.callTool(params) };
  } catch (error) {
    return { kind: 'throw', error };
  }
}

function assertProtocolError(outcome, label, code = -32602) {
  assert.equal(outcome.kind, 'throw', label + ' should be a JSON-RPC protocol error');
  assert.equal(outcome.error?.code, code, label + ' unexpected protocol code');
  assert.equal(typeof outcome.error?.message, 'string');
  assert.ok(outcome.error.message.length > 0, label + ' empty protocol message');
  assertNoStackLeak(outcome.error.message, label);
}

function assertToolListingContract(tools, expectedNames) {
  assert.deepEqual(tools.map((tool) => tool.name), expectedNames);
  assert.deepEqual(
    [...expectedNames].sort(),
    operationNamesForSurface('stdio', {
      allowMutations: expectedNames.includes('trigger_create'),
    }).sort(),
  );
  const seen = new Set();
  for (const tool of tools) {
    assert.equal(typeof tool.name, 'string');
    assert.ok(tool.name.length > 0);
    assert.equal(seen.has(tool.name), false, 'duplicate tool ' + tool.name);
    seen.add(tool.name);
    assert.equal(typeof tool.description, 'string', tool.name + ' missing description');
    assert.ok(tool.description.trim().length > 0, tool.name + ' empty description');
    assert.equal(tool.inputSchema?.type, 'object', tool.name + ' inputSchema.type');
    assert.equal(
      tool.inputSchema?.properties === undefined ||
        (tool.inputSchema.properties && typeof tool.inputSchema.properties === 'object'),
      true,
      tool.name + ' inputSchema.properties',
    );
    assert.equal(tool.outputSchema?.type, 'object', tool.name + ' outputSchema.type');
    const manifest = Object.values(OPERATION_MANIFEST).find((entry) => entry.name === tool.name);
    assert.ok(manifest, 'unlisted tool ' + tool.name);
  }
}

async function startRawServer({ writeEnabled = false } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'ei-mcp-hardening-raw-'));
  const child = spawn(process.execPath, ['bin/mcp-event-intelligence.mjs', 'mcp'], {
    cwd: rootDir,
    env: serverEnv(dataDir, writeEnabled),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  await waitFor(
    () => stderr.includes('mcp_event_intelligence_stdio_ready'),
    8000,
    'MCP stdio server did not become ready: ' + stderr,
  );
  return {
    child,
    dataDir,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    send(message) {
      const line = typeof message === 'string' ? message : JSON.stringify(message);
      child.stdin.write(line + '\n');
    },
    parsedStdout() {
      return stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
    async waitForId(id, timeoutMs = 4000) {
      await waitFor(
        () => this.parsedStdout().some((message) => message.id === id),
        timeoutMs,
        'timed out waiting for JSON-RPC id ' + id + ': ' + stdout,
      );
      return this.parsedStdout().find((message) => message.id === id);
    },
    async close({ signal } = {}) {
      if (child.exitCode === null && child.signalCode === null) {
        if (signal) child.kill(signal);
        else child.stdin.end();
        const exited = await Promise.race([
          once(child, 'exit').then(([code, exitSignal]) => ({ code, signal: exitSignal })),
          new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 4000)),
        ]);
        if (exited.timeout) {
          child.kill('SIGKILL');
          await once(child, 'exit');
          throw new Error('MCP stdio child lingered after ' + (signal ?? 'stdin end'));
        }
      }
      const leftover = processExists(child.pid);
      await rm(dataDir, { recursive: true, force: true });
      await assert.rejects(() => stat(dataDir), { code: 'ENOENT' });
      assert.equal(leftover, false, 'MCP stdio child still running after shutdown');
      return child.exitCode;
    },
  };
}

test('advertised MCP tools have schema, description, and deterministic listing order', async () => {
  const first = await connect();
  const second = await connect({ writeEnabled: true });
  try {
    const listed = await first.client.listTools();
    const listedAgain = await first.client.listTools();
    assertToolListingContract(listed.tools, READ_TOOL_ORDER);
    assert.deepEqual(
      listedAgain.tools.map((tool) => tool.name),
      listed.tools.map((tool) => tool.name),
    );
    assert.deepEqual(
      listedAgain.tools.map((tool) => tool.description),
      listed.tools.map((tool) => tool.description),
    );

    const writeListed = await second.client.listTools();
    const writeListedAgain = await second.client.listTools();
    assertToolListingContract(writeListed.tools, WRITE_TOOL_ORDER);
    assert.deepEqual(
      writeListedAgain.tools.map((tool) => tool.name),
      WRITE_TOOL_ORDER,
    );

    const replica = await connect();
    try {
      const replicaListed = await replica.client.listTools();
      assert.deepEqual(
        replicaListed.tools.map((tool) => tool.name),
        READ_TOOL_ORDER,
      );
    } finally {
      await replica.close();
    }
  } finally {
    await first.close();
    await second.close();
  }
});

test('malformed, missing, and unknown MCP tool calls fail closed without crashing', async () => {
  const session = await connect({ writeEnabled: true });
  try {
    const { tools } = await session.client.listTools();
    const names = tools.map((tool) => tool.name);

    assertProtocolError(
      await callAllowingProtocolError(session.client, {
        name: 'not_a_real_tool',
        arguments: {},
      }),
      'unknown tool',
    );
    assertProtocolError(
      await callAllowingProtocolError(session.client, {
        name: 'runtime_status',
        arguments: 'nope',
      }),
      'non-object arguments',
    );

    const missingRequired = [
      ['trigger_inspect', {}],
      ['wake_hydrate', {}],
      ['trigger_simulate', {}],
      ['trigger_plan', {}],
      ['trigger_create', {}],
      ['trigger_pause', { triggerId: 'owned' }],
      ['trigger_resume', { triggerId: 'owned' }],
      ['trigger_delete', { triggerId: 'owned' }],
      ['trigger_update', { triggerId: 'owned' }],
    ];
    for (const [name, args] of missingRequired) {
      const outcome = await callAllowingProtocolError(session.client, {
        name,
        arguments: args,
      });
      assert.equal(outcome.kind, 'result', name + ' missing args should stay in-band');
      assertStructuredToolError(outcome.result, name + ' missing arguments');
      assert.match(outcome.result.content[0].text, /Invalid arguments|Invalid input|expected/i);
    }

    const wrongTypes = [
      ['trigger_inspect', { triggerId: 12 }],
      ['wake_hydrate', { wakeId: ['wake'] }],
      ['event_sources_list', { connectionIds: 'abc' }],
      ['trigger_language_describe', { category: 1 }],
      ['derived_contracts_list', { eventName: false }],
      ['trigger_list', { ownerOnly: false }],
      ['trigger_plan', { events: 'release.ready' }],
      ['trigger_simulate', { definition: [], events: {} }],
      ['trigger_create', { confirmationId: 9 }],
      ['trigger_pause', { triggerId: 't', version: 1, confirmationId: 'c' }],
    ];
    for (const [name, args] of wrongTypes) {
      const outcome = await callAllowingProtocolError(session.client, {
        name,
        arguments: args,
      });
      assert.equal(outcome.kind, 'result', name + ' wrong types should stay in-band');
      assertStructuredToolError(outcome.result, name + ' wrong-type arguments');
    }

    for (const name of names) {
      const outcome = await callAllowingProtocolError(session.client, { name });
      if (outcome.kind === 'throw') {
        assertProtocolError(outcome, name + ' omitted arguments');
      } else if (outcome.result.isError) {
        assertStructuredToolError(outcome.result, name + ' omitted arguments');
      } else {
        assert.equal(
          ['event_sources_list', 'trigger_list', 'derived_contracts_list', 'runtime_status',
            'trigger_language_describe'].includes(name),
          true,
          name + ' accepted omitted arguments unexpectedly',
        );
        assertNoStackLeak(outcome.result, name + ' omitted arguments');
      }
    }

    const status = await session.client.callTool({
      name: 'runtime_status',
      arguments: {},
    });
    assert.equal(status.isError, undefined);
    assert.equal(status.structuredContent.writeEnabled, true);
    assertNoStackLeak(status, 'runtime_status after malformed calls');
  } finally {
    await session.close();
  }
});

test('read-only MCP surface hides mutation tools as unknown names', async () => {
  const session = await connect();
  try {
    for (const name of [
      'trigger_create',
      'trigger_pause',
      'trigger_resume',
      'trigger_delete',
      'trigger_update',
    ]) {
      assertProtocolError(
        await callAllowingProtocolError(session.client, {
          name,
          arguments: { confirmationId: 'confirmed-by-test' },
        }),
        name + ' while writes disabled',
      );
    }
    const status = await session.client.callTool({
      name: 'runtime_status',
      arguments: {},
    });
    assert.equal(status.structuredContent.writeEnabled, false);
  } finally {
    await session.close();
  }
});

test('MCP tool boundary limits fail closed for empty, oversized, and non-positive values', async () => {
  const session = await connect({ writeEnabled: true });
  try {
    const oversizedId = 'a'.repeat(201);
    const oversizedInstruction = 'i'.repeat(4001);
    const cases = [
      ['trigger_inspect', { triggerId: '' }],
      ['trigger_inspect', { triggerId: 'owned', version: '' }],
      ['trigger_inspect', { triggerId: 'owned', matchId: '' }],
      ['wake_hydrate', { wakeId: '' }],
      ['derived_contracts_list', { eventName: '' }],
      ['trigger_language_describe', { operator: '' }],
      ['trigger_language_describe', { category: 'not-a-category' }],
      ['trigger_create', { confirmationId: '' }],
      ['trigger_pause', { triggerId: '', version: '1', confirmationId: 'c' }],
      ['trigger_update', {
        triggerId: 't',
        expectedVersion: '',
        definition: {},
        confirmationId: 'c',
      }],
      ['trigger_plan', {
        triggerId: '',
        events: [{ event: 'release.ready' }],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        triggerId: oversizedId,
        events: [{ event: 'release.ready' }],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: '' }],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        withinMs: 0,
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        withinMs: -1,
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        lifecycle: { maxFirings: 0 },
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        lifecycle: { maxFirings: -3 },
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        lifecycle: { cooldownMs: -1 },
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        eventTime: { allowedLatenessMs: -1 },
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: '' },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        target: { runtime: 'demo', kind: 'task', id: 'release-review' },
        continuation: { instruction: oversizedInstruction },
      }],
      ['trigger_plan', {
        events: [{ event: 'release.ready' }],
        target: { runtime: '', kind: 'task', id: 'release-review' },
        continuation: { instruction: 'Review the release.' },
      }],
      ['trigger_simulate', {
        definition: {},
        events: [],
        order: 'wall_clock',
      }],
      ['trigger_simulate', {
        definition: {},
        events: [],
        until: 'not-a-timestamp',
      }],
    ];

    for (const [name, args] of cases) {
      const outcome = await callAllowingProtocolError(session.client, {
        name,
        arguments: args,
      });
      assert.equal(outcome.kind, 'result', name + ' boundary case threw');
      assertStructuredToolError(outcome.result, name + ' ' + JSON.stringify(args).slice(0, 80));
    }

    const unknownInspect = await session.client.callTool({
      name: 'trigger_inspect',
      arguments: { triggerId: 'missing-trigger-id' },
    });
    assertStructuredToolError(unknownInspect, 'unknown inspect id');
    assert.equal(
      unknownInspect.structuredContent.code,
      'EVENT_INTELLIGENCE_RESOURCE_NOT_FOUND',
    );

    const unknownWake = await session.client.callTool({
      name: 'wake_hydrate',
      arguments: { wakeId: 'missing-wake-id' },
    });
    assertStructuredToolError(unknownWake, 'unknown wake id');
    assert.equal(
      unknownWake.structuredContent.code,
      'EVENT_INTELLIGENCE_RESOURCE_NOT_FOUND',
    );

    const oversizedInspect = await session.client.callTool({
      name: 'trigger_inspect',
      arguments: { triggerId: 'z'.repeat(4096) },
    });
    assertStructuredToolError(oversizedInspect, 'oversized inspect id');
    assert.equal(
      oversizedInspect.structuredContent.code,
      'EVENT_INTELLIGENCE_RESOURCE_NOT_FOUND',
    );

    const status = await session.client.callTool({
      name: 'runtime_status',
      arguments: {},
    });
    assert.equal(status.isError, undefined);
  } finally {
    await session.close();
  }
});

test('JSON-RPC error boundary rejects unknown methods and malformed requests without crashing', async () => {
  const server = await startRawServer();
  try {
    assert.equal(server.stdout, '', 'stdio MCP must keep stdout reserved for JSON-RPC');
    const ready = JSON.parse(
      server.stderr.split('\n').find((line) => line.includes('mcp_event_intelligence_stdio_ready')),
    );
    assert.equal(ready.message, 'mcp_event_intelligence_stdio_ready');
    assert.equal(ready.writeEnabled, false);
    assert.equal(ready.mcpProtocolTarget, PROTOCOL_VERSION);
    assert.equal(ready.dataDir, server.dataDir);

    server.send({
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: { _meta: ENVELOPE },
    });
    const discovered = await server.waitForId(1);
    assert.equal(discovered.error, undefined);
    assert.deepEqual(discovered.result.supportedVersions, [PROTOCOL_VERSION]);

    server.send('this is not json');
    server.send({
      jsonrpc: '2.0',
      id: 2,
      method: 'no/such/method',
      params: { _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 12, _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'not_a_tool', arguments: {}, _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'runtime_status', arguments: 'nope', _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/list',
      params: { _meta: ENVELOPE },
    });
    server.send({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'runtime_status', arguments: {}, _meta: ENVELOPE },
    });

    const unknownMethod = await server.waitForId(2);
    assert.equal(unknownMethod.error.code, -32601);
    assertNoStackLeak(unknownMethod, 'unknown method');

    for (const id of [3, 4, 5, 6]) {
      const message = await server.waitForId(id);
      assert.equal(message.error.code, -32602, 'id ' + id);
      assert.equal(typeof message.error.message, 'string');
      assertNoStackLeak(message, 'json-rpc id ' + id);
    }

    const listed = await server.waitForId(7);
    assert.deepEqual(
      listed.result.tools.map((tool) => tool.name),
      READ_TOOL_ORDER,
    );
    const status = await server.waitForId(8);
    assert.equal(status.error, undefined);
    assert.equal(status.result.structuredContent.writeEnabled, false);
    assert.equal(server.child.exitCode, null);

    for (const line of server.stdout.split('\n').filter(Boolean)) {
      const parsed = JSON.parse(line);
      assert.equal(parsed.jsonrpc, '2.0');
      assertNoStackLeak(parsed, 'stdout JSON-RPC');
    }
  } finally {
    const code = await server.close();
    assert.equal(code, 0);
  }
});

test('MCP stdio server starts cleanly and exits on stdin end, SIGTERM, and SIGINT', async () => {
  const stdinServer = await startRawServer();
  const dataEntries = await readdir(stdinServer.dataDir);
  assert.equal(
    dataEntries.every((name) => !name.startsWith('.tmp') && name !== 'undefined'),
    true,
  );
  const stdinCode = await stdinServer.close();
  assert.equal(stdinCode, 0);

  const termServer = await startRawServer();
  const termCode = await termServer.close({ signal: 'SIGTERM' });
  assert.equal(termCode, 0);

  const intServer = await startRawServer();
  const intCode = await intServer.close({ signal: 'SIGINT' });
  assert.equal(intCode, 0);

  await assert.rejects(() => stat(path.join(rootDir, 'data')), { code: 'ENOENT' });
});
