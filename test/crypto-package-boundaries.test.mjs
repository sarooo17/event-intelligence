import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyPackageCryptoBoundaries,inspectPackageCryptoBoundaries} from
  '../scripts/evidence/crypto-package-boundaries.mjs';

test('unshipped test is not a reviewed file; shipped conformance and compiled runtime remain visible',()=>{
  const files=[
    {path:'src/a.ts',scope:'runtime-source'},
    {path:'conformance/host.mjs',scope:'test-conformance'},
    {path:'test/fixture.test.mjs',scope:'test-conformance'},
    {path:'test/compiled.ts',scope:'test-conformance'},
    {path:'scripts/lib/wake.mjs',scope:'runtime-source'},
  ].map(f=>({...f,blob:'a'.repeat(40),candidates:[{category:'digest',lines:[1]}]}));
  const inventory={sourceCommit:'a'.repeat(40),sourceTree:'b'.repeat(40),files,
    reviewedCoverage:{annotatedFiles:[{path:'scripts/lib/wake.mjs',status:'exact-note'}]}};
  const pack={name:'fixture',version:'1',files:['dist/src/a.js','conformance/host.mjs',
    'dist/test/compiled.js','scripts/lib/wake.mjs'].map(path=>({path}))};
  const result=classifyPackageCryptoBoundaries(inventory,pack);
  assert.equal(result.semanticAuditComplete,false);
  assert.equal(result.exactNotes,1);
  assert.equal(result.unshippedTestCandidates,1);
  assert.deepEqual(result.unreviewedShipped.map(x=>x.path),['src/a.ts','conformance/host.mjs','test/compiled.ts']);
  assert.deepEqual(result.packedTestPaths,['dist/test/compiled.js']);
  assert.throws(()=>classifyPackageCryptoBoundaries(inventory,{...pack,files:[{path:'../escape'}]}));
});
test('actual npm package manifest excludes private crypto evidence and test trees',()=>{
  const report=inspectPackageCryptoBoundaries();
  assert.ok(report.packedFiles>0);
  assert.ok(report.candidates>0);
  assert.equal(report.semanticAuditComplete,false);
  assert.deepEqual(report.privateEvidencePaths,[]);
  assert.deepEqual(report.packedTestPaths,[]);
  assert.ok(report.unshippedTestCandidates>0);
  assert.ok(report.dispositions.some(d=>d.path==='scripts/lib/github-webhook.mjs'&&
    d.shippedPaths.includes(d.path)));
  // Report missing notes without changing branch protection or claiming
  // semantic review of every test. Version-specific qualification must
  // examine this list; an evolving repository can add legitimate candidates.
  console.log('Crypto package boundary evidence: '+JSON.stringify({
    sourceCommit:report.sourceCommit,packedFiles:report.packedFiles,candidates:report.candidates,
    exactNotes:report.exactNotes,unshippedTestCandidates:report.unshippedTestCandidates,
    needsExactNote:report.needsExactNote,unreviewedShipped:report.unreviewedShipped,
    privateEvidencePaths:report.privateEvidencePaths,packedTestPaths:report.packedTestPaths,
    semanticAuditComplete:report.semanticAuditComplete}));
});
