import assert from 'node:assert/strict';
import test from 'node:test';
import { startMcpEventsBetaHttpFixture } from '../conformance/mcp-events-beta-http-fixture.mjs';

const protocolVersion = '2026-07-28';
const extensionId = 'io.modelcontextprotocol/events';

function requestBody(method, params = {}) {
  return {
    jsonrpc: '2.0',
    id: 7,
    method,
    params: {
      ...params,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': protocolVersion,
        'io.modelcontextprotocol/clientInfo': {
          name: 'ei-fixture-test',
          version: '0',
        },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  };
}

function headers(method, name) {
  const result = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': protocolVersion,
    'mcp-method': method,
  };
  if (name !== undefined) result['mcp-name'] = name;
  return result;
}

async function post(url, method, params, name) {
  const response = await fetch(url, {
    method: 'POST',
    headers: headers(method, name),
    body: JSON.stringify(requestBody(method, params)),
  });
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: response.status, body };
}

test('localhost fixture serves EI list and poll over the SDK 2026-07-28 HTTP host', async () => {
  const fixture = await startMcpEventsBetaHttpFixture();
  try {
    const discovered = await post(fixture.url, 'server/discover');
    assert.equal(discovered.status, 200);
    assert.equal(discovered.body.result.resultType, 'complete');
    assert.deepEqual(
      discovered.body.result.capabilities.extensions[extensionId],
      { listChanged: false },
    );

    const listed = await post(fixture.url, 'events/list');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.result.resultType, 'complete');
    assert.equal(listed.body.result.events.length, 1);
    assert.equal(listed.body.result.events[0].name, 'fixture.sample');
    assert.match(listed.body.result.nextCursor, /^mcp-events-list-v1:1$/);
    const pageTwo = await post(fixture.url, 'events/list', {
      cursor: listed.body.result.nextCursor,
    });
    assert.equal(pageTwo.body.result.events.length, 1);
    assert.equal(pageTwo.body.result.events[0].name, 'fixture.other');
    assert.equal(pageTwo.body.result.nextCursor, undefined);

    const polled = await post(
      fixture.url,
      'events/poll',
      { name: 'fixture.sample', arguments: {}, cursor: null },
      'fixture.sample',
    );
    assert.equal(polled.status, 200);
    assert.deepEqual(polled.body.result.events, []);
    assert.equal(typeof polled.body.result.cursor, 'string');
    assert.equal(polled.body.result.resultType, 'complete');
    assert.equal(polled.body.result.hasMore, false);
    assert.equal(polled.body.result.truncated, false);
    const bootstrap = polled.body.result.cursor;

    const capped = await post(
      fixture.url,
      'events/poll',
      { name: 'fixture.sample', arguments: {}, cursor: bootstrap, maxEvents: 1 },
      'fixture.sample',
    );
    assert.equal(capped.body.result.events.length, 1);
    assert.equal(capped.body.result.events[0].eventId, 'upstream-evt-stale');
    assert.equal(capped.body.result.events[0].name, 'fixture.sample');
    assert.equal(typeof capped.body.result.events[0].timestamp, 'string');
    assert.equal(typeof capped.body.result.events[0].data, 'object');
    assert.equal(capped.body.result.hasMore, true);
    assert.equal(capped.body.result.truncated, false);

    const aged = await post(
      fixture.url,
      'events/poll',
      {
        name: 'fixture.sample',
        arguments: {},
        cursor: bootstrap,
        maxAgeMs: 300000,
        maxEvents: 1,
      },
      'fixture.sample',
    );
    assert.equal(aged.body.result.truncated, true);
    assert.equal(aged.body.result.hasMore, true);
    assert.equal(aged.body.result.events.length, 1);
    assert.equal(aged.body.result.events[0].eventId, 'upstream-evt-1');
    assert.equal(typeof aged.body.result.cursor, 'string');
    assert.notEqual(aged.body.result.cursor, null);

    const unknown = await post(
      fixture.url,
      'events/poll',
      { name: 'missing.event', arguments: {}, cursor: null },
      'missing.event',
    );
    assert.equal(unknown.body.error.code, -32023);

    const fractional = await post(
      fixture.url,
      'events/poll',
      { name: 'fixture.sample', arguments: {}, cursor: null, maxAgeMs: 1.5 },
      'fixture.sample',
    );
    assert.equal(fractional.body.error.code, -32602);
    assert.match(fractional.body.error.message, /maxAgeMs/);

    const wrongType = await post(
      fixture.url,
      'events/poll',
      { name: 'fixture.sample', arguments: { label: 12345 }, cursor: null },
      'fixture.sample',
    );
    assert.equal(wrongType.body.error.code, -32602);

    const mismatchResponse = await fetch(fixture.url, {
      method: 'POST',
      headers: headers('events/list'),
      body: JSON.stringify(requestBody('events/poll', {
        name: 'fixture.sample',
        arguments: {},
        cursor: null,
      })),
    });
    const mismatchBody = await mismatchResponse.json();
    assert.equal(mismatchResponse.status, 400);
    assert.equal(mismatchBody.error.code, -32020);

    const missingName = await fetch(fixture.url, {
      method: 'POST',
      headers: headers('events/poll'),
      body: JSON.stringify(requestBody('events/poll', {
        name: 'fixture.sample',
        arguments: {},
        cursor: null,
      })),
    });
    const missingNameBody = await missingName.json();
    assert.equal(missingName.status, 200);
    assert.equal(missingNameBody.result.events.length, 0);
  } finally {
    await fixture.close();
  }
});

test('host Mcp-Name adapter rejects missing and mismatched poll headers', async () => {
  const fixture = await startMcpEventsBetaHttpFixture({ mcpNameAdapter: true });
  try {
    const missing = await fetch(fixture.url, {
      method: 'POST',
      headers: headers('events/poll'),
      body: JSON.stringify(requestBody('events/poll', {
        name: 'fixture.sample',
        arguments: {},
        cursor: null,
      })),
    });
    const missingBody = await missing.json();
    assert.equal(missing.status, 400);
    assert.equal(missingBody.error.code, -32020);

    const mismatch = await fetch(fixture.url, {
      method: 'POST',
      headers: headers('events/poll', 'fixture.sample-mismatch'),
      body: JSON.stringify(requestBody('events/poll', {
        name: 'fixture.sample',
        arguments: {},
        cursor: null,
      })),
    });
    const mismatchBody = await mismatch.json();
    assert.equal(mismatch.status, 400);
    assert.equal(mismatchBody.error.code, -32020);

    const listed = await post(fixture.url, 'events/list');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.result.events[0].name, 'fixture.sample');

    const accepted = await post(
      fixture.url,
      'events/poll',
      { name: 'fixture.sample', arguments: {}, cursor: null },
      'fixture.sample',
    );
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body.result.events, []);

    const nameless = await post(fixture.url, 'events/poll', {
      arguments: {},
      cursor: null,
    });
    assert.equal(nameless.status, 200);
    assert.equal(nameless.body.error.code, -32602);
  } finally {
    await fixture.close();
  }
});
