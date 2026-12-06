import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { classifyCryptoCandidates, inventoryCrypto } from '../scripts/evidence/crypto-inventory.mjs';

test('crypto discovery reports only category and line, not raw text',()=>{
  const text="import { createHash as h } from 'node:crypto';\n"+
    "const digest = h('sha256');\n"+
    "const unrelated = 'not-to-be-exported';\n"+
    "const sig = 'ML-DSA-65';\n"+
    "crypto.subtle.digest('SHA-256', data);";
  const result=classifyCryptoCandidates(text);
  assert.deepEqual(result.find(x=>x.category==='crypto-module').lines,[1]);
  assert.deepEqual(result.find(x=>x.category==='digest').lines,[1,2,5]);
  assert.deepEqual(result.find(x=>x.category==='asymmetric-signature').lines,[4]);
  assert.deepEqual(result.find(x=>x.category==='webcrypto').lines,[5]);
  assert.equal(JSON.stringify(result).includes('not-to-be-exported'),false);
});

test('inventory pins immutable commit/tree/blob and ignores dirty/untracked files',()=>{
  const cwd=mkdtempSync(path.join(os.tmpdir(),'ei-crypto-inventory-'));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  try {
    git('init','-q');
    git('config','user.name','EI fixture');git('config','user.email','fixture@example.invalid');
    mkdirSync(path.join(cwd,'src'));
    writeFileSync(path.join(cwd,'src','a.ts'),"const x = 'Ed25519';\n");
    writeFileSync(path.join(cwd,'src','b.ts'),"const x = 1;\n");
    writeFileSync(path.join(cwd,'package-lock.json'),'{"name":"fixture"}');
    git('add','.');git('commit','-qm','fixture');
    const commit=git('rev-parse','HEAD');
    const initial=inventoryCrypto({cwd});
    assert.equal(initial.sourceCommit,commit);
    assert.equal(initial.sourceTree,git('rev-parse','HEAD^{tree}'));
    assert.equal(initial.scannedFiles,3);
    assert.equal(initial.filesWithCandidates,1);
    assert.deepEqual(initial.files.find(x=>x.path==='src/b.ts').candidates,[]);
    assert.equal(initial.files.find(x=>x.path==='src/a.ts').blob,git('rev-parse','HEAD:src/a.ts'));
    writeFileSync(path.join(cwd,'src','a.ts'),"const x = 'RSA';\n");
    writeFileSync(path.join(cwd,'src','untracked.ts'),"const x = 'HMAC';\n");
    assert.deepEqual(inventoryCrypto({cwd}),initial);
    assert.deepEqual(inventoryCrypto({cwd,revision:commit}),initial);
    assert.throws(()=>inventoryCrypto({cwd,revision:'--bad-option'}));
  } finally { rmSync(cwd,{recursive:true,force:true}); }
});

test('real repository inventory covers known cryptographic and external boundaries',()=>{
  const report=inventoryCrypto();
  const find=(file,category)=>report.files.find(x=>x.path===file)?.candidates.some(c=>c.category===category);
  assert.ok(report.scannedFiles>=180);
  assert.deepEqual(report.skipped,[]);
  assert.equal(find('scripts/lib/crypto-signature-suites.mjs','asymmetric-signature'),true);
  assert.equal(find('scripts/lib/github-webhook.mjs','mac'),true);
  assert.equal(find('scripts/lib/generic-runtime-wake.mjs','mac'),true);
  assert.equal(find('src/intelligenceProtocol/canonical.ts','webcrypto'),true);
  assert.equal(find('scripts/validation/standalone-mcp-source-oracle.mjs','key-handling'),true);
  assert.equal(report.files.some(x=>x.path==='package-lock.json'&&x.scope==='dependency-manifest'),true);
  assert.equal(report.files.some(x=>x.path==='.github/workflows/publish-npm.yml'&&x.scope==='infrastructure'),true);
});

test('Go cross-provider oracle and deployment/auth configuration are in discovery scope',()=>{
  const text="import \"crypto/rand\"\nimport \"github.com/cloudflare/circl/sign/mldsa/mldsa65\"\n"+
    "pub, private, err := mldsa65.GenerateKey(rand.Reader)\n"+
    "const sslmode = 'verify-full';\n";
  const result=classifyCryptoCandidates(text);
  assert.deepEqual(result.find(c=>c.category==='crypto-module').lines,[1,2]);
  assert.deepEqual(result.find(c=>c.category==='asymmetric-signature').lines,[2,3]);
  assert.deepEqual(result.find(c=>c.category==='randomness').lines,[3]);
  assert.deepEqual(result.find(c=>c.category==='transport-or-auth').lines,[4]);
  const report=inventoryCrypto();
  const oracle=report.files.find(f=>f.path==='test/fixtures/crypto-circl-oracle.go');
  assert.equal(oracle?.scope,'test-conformance');
  assert.ok(oracle.candidates.some(c=>c.category==='asymmetric-signature'));
  assert.ok(oracle.candidates.some(c=>c.category==='randomness'));
  assert.equal(report.files.find(f=>f.path==='server.json')?.scope,'infrastructure');
});
