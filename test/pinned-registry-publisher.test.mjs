import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('validation and release use one exact checked publisher installer, not latest',()=>{
  const launch=read('.github/workflows/mcp-launch-check.yml');
  const release=read('.github/workflows/release.yml');
  for(const workflow of [launch,release]){
    assert.equal(workflow.match(/run: bash scripts\/evidence\/install-pinned-mcp-publisher\.sh/g)?.length,1);
    assert.ok(!workflow.includes('registry/releases/latest'));
  }
  const installer=read('scripts/evidence/install-pinned-mcp-publisher.sh');
  assert.match(installer,/^version=v\d+\.\d+\.\d+$/m);
  assert.match(installer,/^sha256=[a-f0-9]{64}$/m);
  assert.ok(installer.indexOf('sha256sum --check -')<installer.indexOf('tar -xzf'));
  assert.ok(installer.indexOf('tar -xzf')<installer.indexOf('install -m 0755'));
  assert.ok(!installer.includes('releases/latest'));
  assert.match(release,/workflow_run:/);
  assert.match(release,/workflows: \["Publish npm"\]/);
  assert.match(release,/v1-release-readiness\.mjs --strict/);
});
