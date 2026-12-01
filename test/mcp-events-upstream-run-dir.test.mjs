import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareScenarioDir, findChecks } from '../scripts/evidence/mcp-events-upstream-discovery-poll.mjs';

test('scenario invocations isolate stale and concurrent evidence, including missing output', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ei-events-evidence-'));
  try {
    const scenarioDir = path.join(root, 'unshimmed', 'events-poll');
    const first = await prepareScenarioDir(scenarioDir);
    const checks = path.join(first, 'checks.json');
    await writeFile(checks, JSON.stringify([{id:'stale'}]));
    const [second, third] = await Promise.all([
      prepareScenarioDir(scenarioDir), prepareScenarioDir(scenarioDir),
    ]);
    assert.equal(new Set([first,second,third]).size,3);
    assert.deepEqual((await findChecks(first)).checks,[{id:'stale'}]);
    assert.equal(await findChecks(second),null);
    assert.equal(await findChecks(third),null);
    await writeFile(path.join(second,'checks.json'),JSON.stringify([{id:'fresh'}]));
    assert.deepEqual((await findChecks(second)).checks,[{id:'fresh'}]);
    assert.equal(await findChecks(third),null);
    assert.deepEqual(JSON.parse(await readFile(checks,'utf8')),[{id:'stale'}]);
  } finally { await rm(root,{recursive:true,force:true}); }
});
