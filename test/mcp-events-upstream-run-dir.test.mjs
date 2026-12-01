import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareScenarioDir } from '../scripts/evidence/mcp-events-upstream-discovery-poll.mjs';

test('prepareScenarioDir removes checks left by an earlier invocation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-events-evidence-'));
  const scenarioDir = path.join(root, 'unshimmed', 'events-poll');
  const staleDir = path.join(scenarioDir, 'server-events-poll-old');
  const stale = path.join(staleDir, 'checks.json');
  await prepareScenarioDir(scenarioDir);
  await mkdir(staleDir);
  await writeFile(stale, '{"stale":true}');
  await prepareScenarioDir(scenarioDir);
  await assert.rejects(readFile(stale, 'utf8'));
  assert.deepEqual(await readdir(scenarioDir), []);
});
