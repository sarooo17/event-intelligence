import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {summarizeReviewedBoundaries} from '../scripts/evidence/crypto-reviewed-coverage.mjs';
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

test('review notes are exact-blob bound, stale/absent/unannotated candidates stay visible',()=>{
  const a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
  const files=[
    {path:'exact.mjs',blob:a,scope:'runtime-source',candidates:[{category:'digest',lines:[1]}]},
    {path:'changed.mjs',blob:b,scope:'runtime-source',candidates:[{category:'digest',lines:[2]}]},
    {path:'new.mjs',blob:c,scope:'runtime-source',candidates:[{category:'mac',lines:[1]}]},
  ];
  const record=path=>({path,blob:a,category:'test',note:'reviewed selected boundary'});
  const manifest={schema:'ei.crypto-reviewed-boundaries.v1',sourceCommit:a,limitation:'Partial notes only',
    records:[record('exact.mjs'),record('changed.mjs'),record('removed.mjs')]};
  const result=summarizeReviewedBoundaries(files,manifest,b);
  assert.deepEqual(result.annotatedFiles.map(f=>f.status),['exact-note','stale-note','absent-or-outside-scan']);
  assert.deepEqual(result.byScope['runtime-source'],{candidateFiles:3,exactNotes:1,staleNotes:1,unannotated:1});
  assert.deepEqual(result.candidatePathsWithoutExactNote,['changed.mjs','new.mjs']);
  assert.equal(result.semanticAuditComplete,false);
  assert.throws(()=>summarizeReviewedBoundaries(files,{...manifest,records:[record('exact.mjs'),record('exact.mjs')]},b));
});
test('committed repository manifest reports exact/stale reviewed archive and oracle blobs',()=>{
  const report=inventoryCrypto();
  const coverage=report.reviewedCoverage;
  assert.ok(coverage);
  assert.equal(coverage.semanticAuditComplete,false);
  assert.ok(coverage.annotatedFiles.length>=30);
  const notes=coverage.annotatedFiles;
  for(const path of ['scripts/lib/github-webhook.mjs','test/fixtures/crypto-circl-oracle.go']){
    const note=notes.find(x=>x.path===path);
    const current=report.files.find(x=>x.path===path);
    assert.ok(note&&current);
    assert.equal(note.currentBlob,current.blob);
    assert.equal(note.status,note.reviewedBlob===current.blob?'exact-note':'stale-note');
  }
  assert.ok(coverage.candidatePathsWithoutExactNote.length>0);
});

test('review manifest and source coverage are read from committed Git objects, not a dirty checkout',()=>{
  const cwd=mkdtempSync(path.join(os.tmpdir(),'ei-reviewed-boundary-'));
  const git=(...args)=>execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
  try{
    git('init','-q');git('config','user.name','EI fixture');git('config','user.email','fixture@example.invalid');
    writeFileSync(path.join(cwd,'example.mjs'),"const algorithm='SHA-256';\n");
    git('add','.');git('commit','-qm','source');
    const sourceCommit=git('rev-parse','HEAD'),blob=git('rev-parse','HEAD:example.mjs');
    mkdirSync(path.join(cwd,'docs','evidence'),{recursive:true});
    const manifestPath=path.join(cwd,'docs','evidence','crypto-reviewed-boundaries.json');
    writeFileSync(manifestPath,JSON.stringify({schema:'ei.crypto-reviewed-boundaries.v1',sourceCommit,
      limitation:'Selected boundary only',records:[{path:'example.mjs',blob,category:'digest',note:'Pinned review'}]}));
    git('add','.');git('commit','-qm','review');
    const report=inventoryCrypto({cwd});
    assert.equal(report.reviewedCoverage.annotatedFiles[0].status,'exact-note');
    writeFileSync(manifestPath,'invalid dirty manifest');
    writeFileSync(path.join(cwd,'example.mjs'),"const algorithm='SHA-384';\n");
    assert.deepEqual(inventoryCrypto({cwd}),report);
    git('add','example.mjs');git('commit','-qm','source changed');
    assert.equal(inventoryCrypto({cwd}).reviewedCoverage.annotatedFiles[0].status,'stale-note');
  }finally{rmSync(cwd,{recursive:true,force:true});}
});

test('lexical discovery includes the public canonical digest helper and re-export',()=>{
  const results=classifyCryptoCandidates('export { sha256Hex } from "./canonical.js";\nconst key=await sha256Hex(input);');
  assert.deepEqual(results.find(x=>x.category==='digest').lines,[1,2]);
  const report=inventoryCrypto();
  assert.ok(report.files.find(f=>f.path==='src/intelligenceProtocol/index.ts').candidates.some(c=>c.category==='digest'));
});
