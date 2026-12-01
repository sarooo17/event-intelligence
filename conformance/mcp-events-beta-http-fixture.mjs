/**
 * Localhost MCP HTTP host for upstream Events discovery/poll evidence.
 *
 * This process is the host transport. It does not reimplement Event
 * Intelligence's events/list or events/poll answers. Those methods are
 * dispatched to createMcpEventsProvider, and the provider's poll callback
 * reads cursors from ExperimentalMcpEventsServer over an empty in-memory
 * log. The log stays empty on purpose: seeding occurrences, a replay
 * ceiling, or a non-poll descriptor would manufacture suite rows the
 * public provider does not serve.
 *
 * Protocol 2026-07-28, server/discover, MCP-Protocol-Version, Mcp-Method,
 * and subscriptions/listen come from @modelcontextprotocol/server 2.0.0.
 * That SDK validates Mcp-Name only for tools/call, prompts/get, and
 * resources/read. This fixture does not add an Events-only Mcp-Name
 * rejector. Push, webhook, and native events/stream are not registered.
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
    'Quiet poll type used so the upstream suite can read a real EI descriptor. No occurrence is appended during a run.',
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

function emptyOccurrenceStore() {
  return {
    latestMcpEventSequence() {
      return 0;
    },
    listMcpOccurrencesAfter() {
      return [];
    },
  };
}

export function createQuietMcpEventsProvider() {
  const reference = new ExperimentalMcpEventsServer(emptyOccurrenceStore());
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
      poll: (request) =>
        reference.poll({
          name: request.name,
          arguments: request.arguments,
          cursor: request.cursor,
          ...(request.maxAgeMs === undefined ? {} : { maxAgeMs: request.maxAgeMs }),
          maxEvents: request.maxEvents,
        }),
    })),
  });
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

function bridgeHttp(handler) {
  return createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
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
  const provider = options.provider ?? createQuietMcpEventsProvider();
  const handler = createMcpHandler(
    () => createFixtureServer(provider),
    { legacy: 'reject', responseMode: 'auto' },
  );
  const httpServer = bridgeHttp(handler);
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
  const fixture = await startMcpEventsBetaHttpFixture();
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
