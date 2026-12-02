/**
 * Localhost MCP HTTP host for upstream Events discovery/poll evidence.
 *
 * events/list and events/poll are dispatched to createMcpEventsProvider.
 * Cursor, maxEvents, hasMore, and truncated replay come from
 * ExperimentalMcpEventsServer reading an in-memory occurrence store.
 * The store stays empty until the first null-cursor poll has taken its
 * bootstrap cursor. Occurrences are then appended after that sequence,
 * so a null cursor still means "now" and later polls see a real backlog.
 *
 * Protocol 2026-07-28, server/discover, MCP-Protocol-Version, Mcp-Method,
 * and subscriptions/listen come from @modelcontextprotocol/server 2.0.0.
 * That SDK validates Mcp-Name for tools/call, prompts/get, and
 * resources/read only. mcpNameAdapter adds the Beta check for the four
 * named events methods at this host boundary. It is off unless requested.
 * Push, webhook, and native events/stream are not registered.
 */
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

import {
  McpServer,
  ProtocolError,
  createMcpHandler,
} from '@modelcontextprotocol/server';
import {
  MCP_EVENTS_CAPABILITY,
  MCP_EVENTS_EXTENSION_ID,
  ExperimentalMcpEventsServer,
  createMcpEventsProvider,
  decodeMcpEventCursor,
  encodeMcpEventCursor,
} from '../dist/src/mcpEvents/provider.js';

const FIXTURE_NAME = 'ei-mcp-events-localhost-fixture';
const FIXTURE_VERSION = '0.0.0-evidence';

/** Leave params untouched so EI, not a fixture schema, validates them. */
const unchangedParams = {
  '~standard': {
    version: 1,
    vendor: 'event-intelligence-conformance-fixture',
    validate(value) {
      return { value };
    },
  },
};

const primaryDescriptor = {
  name: 'fixture.sample',
  description:
    'Poll type whose backlog is appended only after the first null-cursor bootstrap.',
  delivery: ['poll'],
  inputSchema: {
    type: 'object',
    properties: {
      label: { type: 'string' },
    },
    additionalProperties: false,
  },
  payloadSchema: { type: 'object' },
};

const secondaryDescriptor = {
  name: 'fixture.other',
  description:
    'Second poll type so the provider list page size of 1 produces a real nextCursor.',
  delivery: ['poll'],
  inputSchema: { type: 'object', additionalProperties: false },
  payloadSchema: { type: 'object' },
};

const NAMED_EVENT_METHODS = new Set([
  'events/poll',
  'events/stream',
  'events/subscribe',
  'events/unsubscribe',
]);
const HEADER_MISMATCH = -32020;
const STALE_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function createOccurrenceStore() {
  const records = [];
  return {
    latestMcpEventSequence() {
      return records.at(-1)?.sequence ?? 0;
    },
    listMcpOccurrencesAfter(sequence) {
      return records.filter((record) => record.sequence > sequence);
    },
    appendBacklogAfter(sequence, nowMs) {
      const additions = [
        occurrence(sequence + 1, new Date(nowMs - STALE_AGE_MS).toISOString(), {
          eventId: 'upstream-evt-stale',
          data: { kind: 'stale' },
        }),
        occurrence(sequence + 2, new Date(nowMs - 1000).toISOString(), {
          eventId: 'upstream-evt-1',
          data: { kind: 'live', n: 1 },
        }),
        occurrence(sequence + 3, new Date(nowMs - 500).toISOString(), {
          eventId: 'upstream-evt-2',
          data: { kind: 'live', n: 2 },
        }),
        occurrence(sequence + 4, new Date(nowMs).toISOString(), {
          eventId: 'upstream-evt-3',
          data: { kind: 'live', n: 3 },
        }),
      ];
      records.push(...additions);
    },
  };
}

function occurrence(sequence, timestamp, fields) {
  return {
    sequence,
    serverId: 'localhost-fixture',
    event: {
      eventId: fields.eventId,
      name: primaryDescriptor.name,
      timestamp,
      data: fields.data,
      cursor: encodeMcpEventCursor(sequence),
    },
  };
}

export function createMcpEventsFixtureProvider() {
  const store = createOccurrenceStore();
  const reference = new ExperimentalMcpEventsServer(store);
  let primed = false;
  for (const descriptor of [primaryDescriptor, secondaryDescriptor]) {
    reference.registerEvent({
      descriptor,
      matcher: () => true,
    });
  }
  return createMcpEventsProvider({
    listPageSize: 1,
    events: [primaryDescriptor, secondaryDescriptor].map((descriptor) => ({
      descriptor,
      poll: async (request) => {
        const result = await reference.poll({
          name: request.name,
          arguments: request.arguments,
          cursor: request.cursor,
          ...(request.maxAgeMs === undefined ? {} : { maxAgeMs: request.maxAgeMs }),
          maxEvents: request.maxEvents,
        });
        if (
          !primed &&
          request.cursor === null &&
          request.name === primaryDescriptor.name &&
          typeof result.cursor === 'string'
        ) {
          primed = true;
          store.appendBacklogAfter(decodeMcpEventCursor(result.cursor), Date.now());
        }
        return result;
      },
    })),
  });
}

function decodeMcpNameHeader(value) {
  const trimmed = value.trim();
  if (!(trimmed.startsWith('=?base64?') && trimmed.endsWith('?='))) return trimmed;
  const encoded = trimmed.slice('=?base64?'.length, -'?='.length);
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    return undefined;
  }
  try {
    return Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    return undefined;
  }
}

/**
 * Host transport check for Beta Mcp-Name on named events methods.
 * Returns a JSON-RPC error body when params.name is a string and the
 * header is missing, undecodable, or different. A request with no string
 * params.name is not rejected for a missing header: there is no name to
 * mirror, and EI answers -32602. Returns null when the SDK and EI should
 * see the request.
 */
export function rejectMcpNameIfRequired(body, headerValue) {
  let message;
  try {
    message = JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  if (!NAMED_EVENT_METHODS.has(message.method)) return null;
  const params = message.params;
  const name = params && typeof params === 'object' && !Array.isArray(params)
    ? params.name
    : undefined;
  const missing = headerValue === undefined || headerValue === null || headerValue === '';
  const decoded = missing ? undefined : decodeMcpNameHeader(String(headerValue));
  const undecodable = !missing && decoded === undefined;
  const nameMissingOrDifferent = typeof name === 'string' && (missing || decoded !== name);
  if (!undecodable && !nameMissingOrDifferent) return null;
  return {
    jsonrpc: '2.0',
    id: Object.prototype.hasOwnProperty.call(message, 'id') ? message.id : null,
    error: {
      code: HEADER_MISMATCH,
      message: 'HeaderMismatch: Mcp-Name is missing or does not match params.name',
      data: {
        mismatch: {
          header: missing ? '(missing)' : String(headerValue),
          body: typeof name === 'string' ? name : null,
        },
      },
    },
  };
}

async function dispatch(provider, method, params) {
  const response = await provider.handleRequest({
    jsonrpc: '2.0',
    id: 1,
    method,
    params,
  });
  if (response.error) {
    throw new ProtocolError(
      response.error.code,
      response.error.message,
      response.error.data,
    );
  }
  return response.result;
}

function createFixtureServer(provider) {
  const server = new McpServer(
    { name: FIXTURE_NAME, version: FIXTURE_VERSION },
    {
      instructions:
        'Localhost evidence host. events/list and events/poll are answered by the EI provider. This is not an MCP Events certification endpoint.',
      capabilities: {
        extensions: {
          [MCP_EVENTS_EXTENSION_ID]: { ...MCP_EVENTS_CAPABILITY },
        },
      },
    },
  );
  server.server.setRequestHandler(
    'events/list',
    { params: unchangedParams },
    (params) => dispatch(provider, 'events/list', params),
  );
  server.server.setRequestHandler(
    'events/poll',
    { params: unchangedParams },
    (params) => dispatch(provider, 'events/poll', params),
  );
  return server;
}

function bridgeHttp(handler, options) {
  return createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (options.mcpNameAdapter) {
        const header = req.headers['mcp-name'];
        const headerValue = Array.isArray(header) ? header[0] : header;
        const rejected = rejectMcpNameIfRequired(body, headerValue);
        if (rejected) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(JSON.stringify(rejected));
          return;
        }
      }
      const host = req.headers.host ?? '127.0.0.1';
      const url = new URL(req.url ?? '/', `http://${host}`);
      const headers = new Headers();
      for (const [key, value] of Object.entries(req.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const entry of value) headers.append(key, entry);
        } else {
          headers.set(key, value);
        }
      }
      const method = req.method ?? 'GET';
      const request = new Request(url, {
        method,
        headers,
        body: method === 'GET' || method === 'HEAD' ? undefined : body,
      });
      const response = await handler.fetch(request);
      const responseHeaders = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key] = value;
      });
      res.writeHead(response.status, responseHeaders);
      if (!response.body) {
        res.end();
        return;
      }
      const reader = response.body.getReader();
      const abort = () => {
        reader.cancel().catch(() => {});
      };
      req.on('close', abort);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(Buffer.from(value))) {
            await new Promise((resolve) => res.once('drain', resolve));
          }
        }
      } catch {
        // The conformance client aborts subscriptions/listen after the ack.
      } finally {
        req.off('close', abort);
        if (!res.writableEnded) res.end();
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const message = error instanceof Error ? error.message : 'fixture error';
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(message);
    }
  });
}

export async function startMcpEventsBetaHttpFixture(options = {}) {
  const provider = options.provider ?? createMcpEventsFixtureProvider();
  const handler = createMcpHandler(
    () => createFixtureServer(provider),
    { legacy: 'reject', responseMode: 'auto' },
  );
  const httpServer = bridgeHttp(handler, {
    mcpNameAdapter: options.mcpNameAdapter === true,
  });
  const hostname = options.hostname ?? '127.0.0.1';
  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 0, hostname, () => resolve());
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') {
    throw new Error('MCP Events fixture did not bind a TCP port');
  }
  const url = `http://${hostname}:${address.port}/`;
  return {
    url,
    port: address.port,
    provider,
    async close() {
      await handler.close();
      await new Promise((resolve, reject) => {
        httpServer.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const fixture = await startMcpEventsBetaHttpFixture({
    mcpNameAdapter: process.env.MCP_EVENTS_MCP_NAME_ADAPTER === '1',
  });
  process.stdout.write(`${fixture.url}\n`);
  const shutdown = async () => {
    await fixture.close();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    shutdown().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  });
  process.on('SIGTERM', () => {
    shutdown().catch((error) => {
      console.error(error);
      process.exit(1);
    });
  });
}
