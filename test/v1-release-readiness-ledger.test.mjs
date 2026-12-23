import assert from 'node:assert/strict';
import test from 'node:test';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import {
  evaluateV1Readiness, readV1Readiness, releaseContract,
  PUBLISHED_V1_RELEASE, verifyPublishedV1Provenance,
  PUBLISHED_NEXT_0_RELEASE, verifyPublishedNext0Provenance,
  PUBLISHED_STABLE_11_RELEASE, verifyPublishedStable11Provenance,
  ABANDONED_NEXT_1_RELEASE,
  V1_REQUIRED_CRITERIA,V1_OPTIONAL_CRITERIA,verifyV1ReviewedSource,
} from '../scripts/evidence/v1-release-readiness.mjs';
import {classifySafeReleaseVersion} from '../scripts/evidence/safe-release-channel.mjs';

const ledger=JSON.parse(readFileSync(
  new URL('../docs/releases/v1-readiness.json',import.meta.url)));
const clone=x=>structuredClone(x);

test('stable-v1 candidate reports exactly the release rows still unsigned, with no auto-publish',()=>{
  // Published 1.0.0 ledger, evaluated as 1.0.0. The development package
  // identity is a separate blocked candidate and must not change this result.
  const report=evaluateV1Readiness(ledger,'1.0.0');
  const outstanding=V1_REQUIRED_CRITERIA.filter(id=>
    ledger.criteria.find(row=>row.id===id)?.status!=='verified');
  assert.deepEqual(report.errors,[]);
  assert.equal(report.status,outstanding.length?'blocked':'eligible-for-manual-review');
  assert.deepEqual(report.blocked,outstanding);
  assert.equal(report.autoPublish,false);
  assert.equal(report.requiredCount,9);
  assert.equal(report.optionalCount,6);
  assert.equal(V1_REQUIRED_CRITERIA.includes('full-explainability'),true);
  assert.equal(V1_REQUIRED_CRITERIA.includes('semantic-triage'),true);
  assert.equal(ledger.criteria.find(x=>x.id==='full-explainability').required,true);
  assert.equal(ledger.criteria.find(x=>x.id==='semantic-triage').required,true);
  assert.equal(report.blocked.includes('embedded-host-independent'),false);
  assert.equal(ledger.criteria.find(x=>x.id==='embedded-host-independent').required,false);
  assert.equal(ledger.criteria.find(x=>x.id==='embedded-host-independent').status,'blocked');
  assert.equal(report.blocked.includes('security-independent-review'),false);
  assert.equal(report.blocked.includes('pg-scale-measured'),false);
  assert.equal(ledger.criteria.find(x=>x.id==='security-independent-review').issue,317);
  assert.equal(V1_REQUIRED_CRITERIA.includes('pg-retention-audit'),true);
  assert.equal(V1_REQUIRED_CRITERIA.includes('pg-chaos-recovery'),true);
  assert.equal(report.candidateVersion,'1.0.0');
  assert.equal(report.blocked.includes('package-version-not-1.0.0'),false);
  assert.equal(report.blocked.length,outstanding.length);
  assert.equal(report.autoPublish,false);
});

test('ledger rejects missing, duplicated and unknown criteria',()=>{
  for(const mutate of [
    l=>l.criteria.pop(),
    l=>l.criteria.push(clone(l.criteria[0])),
    l=>l.criteria.push({id:'made-up',required:true,status:'verified'}),
    l=>l.targetVersion='0.11.0',
    l=>l.policy='auto-publish',
  ]) {
    const altered=clone(ledger);
    mutate(altered);
    assert.notDeepEqual(evaluateV1Readiness(altered,'1.0.0').errors,[]);
    assert.equal(evaluateV1Readiness(altered,'1.0.0').status,'blocked');
  }
});

test('no required flag can be flipped or marked verified without evidence and review',()=>{
  for(const [id,required] of [
    ...V1_REQUIRED_CRITERIA.map(id=>[id,true]),
    ...V1_OPTIONAL_CRITERIA.map(id=>[id,false]),
  ]) {
    const wrong=clone(ledger);
    wrong.criteria.find(x=>x.id===id).required=!required;
    assert.notDeepEqual(evaluateV1Readiness(wrong,'1.0.0').errors,[]);
  }
  const premature=clone(ledger);
  premature.criteria.find(x=>x.id==='embedded-host-independent').status='verified';
  const rejected=evaluateV1Readiness(premature,'1.0.0');
  assert.ok(rejected.errors.some(x=>x.includes('independent/manual audit evidence')));
  assert.equal(rejected.status,'blocked');
});

test('documented verification structure alone never bypasses other blockers',()=>{
  const isolated=clone(ledger);
  // This negative fixture must remain valid AFTER 9/9 required gates have
  // been signed: construct a genuine missing mandatory gate explicitly
  // instead of assuming the live ledger is perpetually incomplete.
  const required=isolated.criteria.find(x=>x.id==='stored-state-upgrade');
  required.status='blocked';
  delete required.verification;
  const row=isolated.criteria.find(x=>x.id==='embedded-host-independent');
  row.status='verified';
  row.evidence=['https://github.com/sarooo17/event-intelligence/pull/999'];
  row.verification={
    reviewer:'human-operator',
    procedure:'Manual code and external host behavior review',
    date:'2026-10-18',
  };
  const report=evaluateV1Readiness(isolated,'1.0.0');
  assert.deepEqual(report.errors,[]);
  assert.equal(report.status,'blocked');
  assert.deepEqual(report.blocked,
    V1_REQUIRED_CRITERIA.filter(id=>
      isolated.criteria.find(r=>r.id===id)?.status!=='verified'));
  assert.equal(report.autoPublish,false);
});


test('criteria cannot attach security evidence to integration issue or vice versa',()=>{
  const altered=clone(ledger);
  altered.criteria.find(x=>x.id==='security-independent-review').issue=42;
  altered.criteria.find(x=>x.id==='embedded-host-independent').issue=45;
  const report=evaluateV1Readiness(altered,'1.0.0');
  assert.equal(report.status,'blocked');
  assert.ok(report.errors.some(x=>x.includes('security-independent-review')));
  assert.ok(report.errors.some(x=>x.includes('embedded-host-independent')));
});

test('audit date must be a real past or present UTC calendar day',()=>{
  for(const invalid of [
    '9999-99-99','2026-02-30','2030-01-01',
    '2026-13-01','2026-00-01','2026-10-18T00:00:00Z',
  ]) {
    const altered=clone(ledger);
    const row=altered.criteria.find(x=>x.id==='embedded-host-independent');
    row.status='verified';
    row.evidence=['https://github.com/sarooo17/event-intelligence/pull/188'];
    row.verification={
      reviewer:'independent-reviewer',
      procedure:'Verify third-party host conformance',
      date:invalid,
    };
    const report=evaluateV1Readiness(altered,'1.0.0');
    assert.equal(report.status,'blocked',invalid);
    assert.ok(report.errors.some(x=>x.includes('audit evidence')),invalid);
  }
});

test('owner-waived independent authoring is optional but cannot bypass v1 P0 release gates',()=>{
  const waived=clone(ledger);
  const row=waived.criteria.find(x=>x.id==='embedded-host-independent');
  assert.equal(row.required,false);
  assert.equal(row.status,'blocked');
  assert.equal(evaluateV1Readiness(waived,'1.0.0').status,
    evaluateV1Readiness(ledger,'1.0.0').status);
  const malicious=clone(ledger);
  malicious.criteria.find(x=>x.id==='embedded-host-independent').required=true;
  assert.ok(evaluateV1Readiness(malicious,'1.0.0').errors.some(x=>x.includes('embedded-host-independent')));
  const bypass=clone(ledger);
  for(const r of bypass.criteria)if(r.required){
    r.status='verified';
    delete r.verification;
  }
  assert.ok(evaluateV1Readiness(bypass,'1.0.0').errors.length>=9,
    'independent/manual reviewer and specific evidence mandatory for all nine SDK gates');
});

test('2026-10-31 owner SDK scope decision cannot be bypassed by optionalizing #48 or #49',()=>{
  for(const id of ['full-explainability','semantic-triage']){
    const downgraded=clone(ledger);
    downgraded.criteria.find(x=>x.id===id).required=false;
    const report=evaluateV1Readiness(downgraded,'1.0.0');
    assert.equal(report.status,'blocked');
    assert.ok(report.errors.some(x=>x.includes(id)));
  }
  // Even when all other release gates receive auditor metadata, both
  // unresolved product-owner-required workstreams must independently block.
  const priorGatesVerified=clone(ledger);
  for(const row of priorGatesVerified.criteria){
    if(!row.required)continue;
    if(['full-explainability','semantic-triage'].includes(row.id)){
      row.status='blocked';
      delete row.verification;
      continue;
    }
    row.status='verified';
    row.evidence=['https://github.com/sarooo17/event-intelligence/issues/'+row.issue];
    row.verification={reviewer:'independent-auditor',procedure:'Independent manual acceptance review',date:'2026-10-30'};
  }
  const report=evaluateV1Readiness(priorGatesVerified,'1.0.0');
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.blocked,['full-explainability','semantic-triage']);
  assert.equal(report.autoPublish,false);
});


test('2026-10-31 owner scope splits SDK correctness from optional production attestation',()=>{
  const external=['embedded-host-independent','security-independent-review',
    'pg-scale-measured','external-source-finality','provider-billing-and-cancel',
    'production-host-ha-slo'];
  assert.deepEqual([...V1_OPTIONAL_CRITERIA],external);
  assert.equal(V1_REQUIRED_CRITERIA.length,9);
  for(const id of external){
    const row=ledger.criteria.find(x=>x.id===id);
    assert(row,'missing external evidence mapping: '+id);
    assert.equal(row.required,false,id);
    assert.equal(row.status,'blocked',id);
    const wrong=clone(ledger);
    wrong.criteria.find(x=>x.id===id).required=true;
    assert.ok(evaluateV1Readiness(wrong,'1.0.0').errors.some(e=>e.includes(id)),id);
  }
  // External production signoff cannot bypass unsigned SDK core rows.
  // Force the mandatory control rows to blocked even after incremental
  // audited release signoffs begin landing in the real manifest.
  const allExternalApproved=clone(ledger);
  for(const id of ['pg-retention-audit','security-revocation-and-tenant',
    'full-explainability','semantic-triage']){
    const row=allExternalApproved.criteria.find(r=>r.id===id);
    row.status='blocked';
    delete row.verification;
  }
  for(const row of allExternalApproved.criteria){
    if(row.required)continue;
    row.status='verified';
    row.evidence=['https://github.com/sarooo17/event-intelligence/issues/'+row.issue];
    row.verification={reviewer:'operator',
      procedure:'Separate production/enterprise evidence review',
      date:'2026-10-31'};
  }
  const r=evaluateV1Readiness(allExternalApproved,'1.0.0');
  assert.deepEqual(r.errors,[]);
  assert.equal(r.status,'blocked');
  for(const id of ['pg-retention-audit','security-revocation-and-tenant',
    'full-explainability','semantic-triage'])assert.ok(r.blocked.includes(id));
  assert.equal(r.blocked.includes('production-host-ha-slo'),false);
  assert.equal(r.autoPublish,false);
});

test('five source-pinned partial gate signoffs remain BLOCKED until ALL nine pass',()=>{
  const partial=clone(ledger);
  for(const row of partial.criteria)if(row.required){
    row.status='blocked';
    delete row.verification;
  }
  const chosen=['host-contract-and-package','full-explainability',
    'semantic-triage','downstream-pin-policy','pg-chaos-recovery'];
  for(const id of chosen){
    const row=partial.criteria.find(r=>r.id===id);
    row.status='verified';
    row.evidence=['https://github.com/sarooo17/event-intelligence/pull/410'];
    row.verification={reviewer:'reviewer-with-explicit-attribution',
      date:'2026-11-04',procedure:'Review immutable candidate and scoped CI proof',
      sourceCommitSha:'a'.repeat(40)};
  }
  const report=evaluateV1Readiness(partial,'1.0.0',
    {expectedSourceSha:'b'.repeat(40)});
  assert.deepEqual(report.errors,[]);
  assert.deepEqual(report.blocked,V1_REQUIRED_CRITERIA.filter(id=>!chosen.includes(id)));
  assert.equal(report.status,'blocked');
  assert.equal(report.autoPublish,false);
  for(const id of chosen){
    const missing=clone(partial);
    delete missing.criteria.find(r=>r.id===id).verification.sourceCommitSha;
    assert.ok(evaluateV1Readiness(missing,'1.0.0',
      {expectedSourceSha:'b'.repeat(40)}).errors.some(x=>x.includes(id)));
  }
});

test('stable-v1 source signoff pins reviewed ancestor rather than self-referential HEAD',()=>{
  const reviewed='a'.repeat(40),head='b'.repeat(40);
  const signed=clone(ledger);
  for(const row of signed.criteria){
    if(!row.required)continue;
    row.status='verified';
    if(!row.evidence.length)
      row.evidence=['https://github.com/sarooo17/event-intelligence/issues/'+row.issue];
    row.verification={reviewer:'independent-reviewer',date:'2026-11-03',
      procedure:'Inspect code + real PG16 tests before approving candidate',
      sourceCommitSha:reviewed};
  }
  const ready=evaluateV1Readiness(signed,'1.0.0',{expectedSourceSha:head});
  assert.deepEqual(ready.errors,[]);
  assert.equal(ready.status,'eligible-for-manual-review');
  const called=[];
  const git=args=>{
    called.push(args);
    if(args[0]==='rev-parse')return head;
    if(args[0]==='merge-base'||args[0]==='diff')return '';
    throw Error('Unexpected command');
  };
  assert.deepEqual(verifyV1ReviewedSource(signed,head,git),[]);
  assert.deepEqual(called,[
    ['rev-parse','HEAD'],
    ['merge-base','--is-ancestor',reviewed,head],
    ['diff','--quiet',reviewed,head,'--','.',
      ':(exclude)docs/releases/v1-readiness.json'],
  ]);
  assert.equal(ready.autoPublish,false);
});

test('strict release evidence rejects stale trees, missing reviewed SHA and checkout drift',()=>{
  const reviewed='a'.repeat(40),head='b'.repeat(40);
  const signed=clone(ledger);
  for(const row of signed.criteria){
    if(!row.required)continue;
    row.status='verified';
    if(!row.evidence.length)
      row.evidence=['https://github.com/sarooo17/event-intelligence/issues/'+row.issue];
    row.verification={reviewer:'reviewer',date:'2026-11-03',
      procedure:'Reproduce source-pinned evidence',sourceCommitSha:reviewed};
  }
  const missing=clone(signed);
  delete missing.criteria.find(x=>x.id==='full-explainability')
    .verification.sourceCommitSha;
  assert.ok(evaluateV1Readiness(missing,'1.0.0',
    {expectedSourceSha:head}).errors.some(x=>x.includes('full-explainability')));
  assert.ok(evaluateV1Readiness(signed,'1.0.0',
    {expectedSourceSha:'invalid'}).errors.some(x=>x.includes('source SHA')));

  assert.deepEqual(verifyV1ReviewedSource(signed,head,args=>{
    if(args[0]==='rev-parse')return reviewed;
    throw Error('Should stop on HEAD mismatch');
  }),['Checked-out HEAD does not match immutable workflow source SHA']);
  const ancestorFailed=verifyV1ReviewedSource(signed,head,args=>{
    if(args[0]==='rev-parse')return head;
    if(args[0]==='merge-base')throw Error('not ancestor');
    return '';
  });
  assert.ok(ancestorFailed.some(x=>x.includes('not on trusted main baseline')));
  const drift=verifyV1ReviewedSource(signed,head,args=>{
    if(args[0]==='rev-parse')return head;
    if(args[0]==='diff')throw Error('changed runtime code or release notes');
    return '';
  });
  assert.ok(drift.some(x=>x.includes('outside readiness ledger')));
});

test('unmerged branch-only source cannot be attested as if already reviewed on main',()=>{
  const main='b'.repeat(40),unmerged='c'.repeat(40),prHead='d'.repeat(40);
  const staged=clone(ledger);
  for(const row of staged.criteria)if(row.required){
    row.status='blocked';
    delete row.verification;
  }
  const row=staged.criteria.find(r=>r.id==='full-explainability');
  row.status='verified';
  row.verification={reviewer:'bounded AI source audit',date:'2026-11-04',
    procedure:'Review scoped PG16 inspector evidence',
    sourceCommitSha:unmerged};
  const seen=[];
  const git=args=>{
    seen.push(args);
    if(args[0]==='rev-parse')return prHead;
    if(args[0]==='merge-base' &&
       args[2]===main && args[3]===prHead)return '';
    if(args[0]==='merge-base' &&
       args[2]===unmerged && args[3]===main)
      throw Error('reviewed code exists only in PR branch');
    throw Error('untrusted source check: '+args.join(' '));
  };
  const errors=verifyV1ReviewedSource(staged,prHead,git,main);
  assert.ok(errors.some(x=>x.includes('not on trusted main baseline')));
  assert.deepEqual(seen,[
    ['rev-parse','HEAD'],
    ['merge-base','--is-ancestor',unmerged,main],
  ]);
  for(const absent of [null,'invalid']){
    assert.deepEqual(verifyV1ReviewedSource(staged,prHead,git,absent),
      ['Invalid trusted main source SHA']);
  }
  assert.equal(evaluateV1Readiness(staged,'1.0.0').status,'blocked');
});

test('unsigned PR is not blocked merely because trusted main moved ahead',()=>{
  const unsigned=clone(ledger),main='b'.repeat(40),prHead='d'.repeat(40);
  for(const row of unsigned.criteria)if(row.required){
    row.status='blocked';
    delete row.verification;
  }
  const seen=[];
  const check=args=>{
    seen.push(args);
    if(args[0]==='rev-parse')return prHead;
    throw Error('must NOT check main ancestry without a signed gate');
  };
  assert.deepEqual(verifyV1ReviewedSource(unsigned,prHead,check,main),[]);
  assert.deepEqual(seen,[['rev-parse','HEAD']]);
});

test('signed gate requires common reviewed main ancestor and exact code identity on BOTH refs',()=>{
  const approved='a'.repeat(40),main='b'.repeat(40),prHead='c'.repeat(40);
  const signed=clone(ledger);
  for(const row of signed.criteria)if(row.required){
    row.status='blocked';
    delete row.verification;
  }
  const row=signed.criteria.find(r=>r.id==='semantic-triage');
  row.status='verified';
  row.verification={reviewer:'independently-attributed reviewer',
    sourceCommitSha:approved,date:'2026-11-04',
    procedure:'Verify bounded semantic contracts under PG16 multiworker'};
  const seen=[];
  const good=args=>{seen.push(args);
    if(args[0]==='rev-parse')return prHead;
    if(args[0]==='merge-base'||args[0]==='diff')return '';
    throw Error('unexpected Git command');
  };
  assert.deepEqual(verifyV1ReviewedSource(signed,prHead,good,main),[]);
  assert.deepEqual(seen,[
    ['rev-parse','HEAD'],
    ['merge-base','--is-ancestor',approved,main],
    ['merge-base','--is-ancestor',approved,prHead],
    ['diff','--quiet',approved,prHead,'--','.',
      ':(exclude)docs/releases/v1-readiness.json'],
    ['diff','--quiet',approved,main,'--','.',
      ':(exclude)docs/releases/v1-readiness.json'],
  ]);
  const stale=verifyV1ReviewedSource(signed,prHead,args=>{
    if(args[0]==='rev-parse')return prHead;
    if(args[0]==='diff'&&args[3]===main)throw Error('main code changed');
    if(args[0]==='merge-base'||args[0]==='diff')return '';
    throw Error('unexpected Git command');
  },main);
  assert.ok(stale.some(x=>x.includes('differs from reviewed source')));
});

test('npm and MCP stable release workflows fail closed on unsigned 1.0 readiness',()=>{
  const publish=readFileSync(
    new URL('../.github/workflows/publish-npm.yml',import.meta.url),'utf8');
  const release=readFileSync(
    new URL('../.github/workflows/release.yml',import.meta.url),'utf8');
  for(const [workflow,text,finalAction] of [
    ['npm',publish,'npm publish --access public'],
    ['MCP Registry',release,'./mcp-publisher publish server.json'],
  ]){
    assert.ok(text.includes('EI_RELEASE_SOURCE_SHA="$EXPECTED_SOURCE_SHA" node scripts/evidence/v1-release-readiness.mjs --strict'),workflow);
    assert.ok(text.indexOf('v1-release-readiness.mjs --strict') <
      text.indexOf(finalAction),workflow);
    assert.ok(text.includes('test "$(git rev-parse HEAD)" = "$EXPECTED_SOURCE_SHA"'),workflow);
    assert.ok(text.includes('node scripts/evidence/safe-release-channel.mjs "$VERSION"'),workflow);
    // A version equality guard here used to skip the ledger for every
    // version other than 1.0.0, including a blocked development candidate.
    assert.equal(text.includes('if [ "$VERSION" = "1.0.0" ]; then'),false,workflow);
  }
  assert.ok(publish.includes('fetch-depth: 0'));
  assert.ok(publish.includes('Stable npm version already exists; refusing no-op publish'));
  assert.ok(release.includes('head_branch == \'main\''));
  assert.ok(!/^  push:/m.test(release),'Release must not mint stable tags on code pushes');
  const publicCheck=readFileSync(new URL(
    '../.github/workflows/public-release-check.yml',import.meta.url),'utf8');
  assert.ok(publicCheck.includes('git rev-parse --verify refs/remotes/origin/main'));
  assert.ok(publicCheck.includes('EI_RELEASE_REVIEWED_MAIN_SHA="$MAIN_REF"'));
  assert.ok(publicCheck.includes('node scripts/evidence/v1-release-readiness.mjs --review-attestations'));
  assert.ok(publicCheck.includes('node scripts/evidence/v1-release-readiness.mjs --historical'));
  assert.equal(publicCheck.includes('v1-release-readiness.mjs --strict'),false);
  assert.ok(publicCheck.includes('fetch-depth: 0'));
  assert.ok(publicCheck.includes('package-and-container:'));
  assert.ok(publicCheck.includes('npm run pack:check'));
  assert.ok(publicCheck.includes('postgres-security-evidence:'));
  assert.ok(publicCheck.includes('docker build -t mcp-event-intelligence:release-check'));

});

test('canonical npm release classifier blocks build-metadata downgrade and unreviewed future stable',()=>{
  assert.deepEqual(classifySafeReleaseVersion('0.12.0-next.1'),
    {tag:'next',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('1.0.0-rc.1'),
    {tag:'next',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('1.1.0-next.0'),
    {tag:'next',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('1.1.0-next.1'),
    {tag:'next',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('0.11.0'),
    {tag:'latest',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('1.0.0'),
    {tag:'latest',stableV1:true});
  assert.deepEqual(classifySafeReleaseVersion('1.1.0'),
    {tag:'latest',stableV1:false});
  assert.deepEqual(classifySafeReleaseVersion('1.1.1'),
    {tag:'latest',stableV1:false});
  for(const invalid of [
    '1.0.0+build-foo','1.0.0+build.foo','1.0.0+evidence-1',
    '1.1.0+build.1','1.1.1+build.1','01.0.0','1.00.0','1.0.00','1.0.0-rc.01',
    '1.0.0--','1.0.0-rc..1','v1.0.0','1.0','1.0.0 garbage',
    '1.0.1','1.1.2','1.2.0','2.0.0',
  ]) {
    assert.throws(()=>classifySafeReleaseVersion(invalid),
      e=>['EI_RELEASE_VERSION_NOT_CANONICAL','EI_FUTURE_STABLE_POLICY_REQUIRED'].includes(e?.code),invalid);
  }
  for(const future of ['1.0.1','1.1.2','1.2.0','2.0.0']) {
    assert.throws(()=>classifySafeReleaseVersion(future),
      e=>e?.code==='EI_FUTURE_STABLE_POLICY_REQUIRED',future);
  }
});

const stableLedger=JSON.parse(readFileSync(
  new URL('../docs/releases/1.1.0-readiness.json',import.meta.url)));
const patchLedger=JSON.parse(readFileSync(
  new URL('../docs/releases/1.1.1-readiness.json',import.meta.url)));
const retiredNext1Ledger=JSON.parse(readFileSync(
  new URL('../docs/releases/1.1.0-next.1-readiness.json',import.meta.url)));
const historicalNext0Ledger=JSON.parse(readFileSync(
  new URL('../docs/releases/1.1.0-next.0-readiness.json',import.meta.url)));

function unsignedStable(){
  const fixture=clone(stableLedger);
  for(const row of fixture.criteria){
    row.status='blocked';
    row.evidence=[];
    delete row.verification;
  }
  return fixture;
}

function unsignedPatch(){
  const fixture=clone(patchLedger);
  for(const row of fixture.criteria){
    row.status='blocked';
    row.evidence=[];
    delete row.verification;
  }
  return fixture;
}

test('live version ledger reports actual outstanding rows without granting publication',()=>{
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  const server=JSON.parse(readFileSync(new URL('../server.json',import.meta.url)));
  const contract=releaseContract(pkg.version);
  assert.equal(pkg.version,'1.1.1');
  assert.equal(server.version,'1.1.1');
  assert.equal(server.packages[0].version,'1.1.1');
  assert.equal(pkg.version.includes('-'),false);
  assert.equal(contract.ledgerPath,'docs/releases/1.1.1-readiness.json');
  const live=JSON.parse(readFileSync(new URL('../'+contract.ledgerPath,import.meta.url)));
  const report=readV1Readiness();
  const outstanding=live.criteria
    .filter(row=>row.required && row.status!=='verified')
    .map(row=>row.id);
  assert.equal(report.candidateVersion,pkg.version);
  assert.equal(report.targetVersion,pkg.version);
  assert.deepEqual(report.errors,[]);
  assert.equal(report.status,outstanding.length
    ? 'blocked' : 'eligible-for-manual-review');
  assert.equal(report.autoPublish,false);
  assert.equal(report.publicationAuthorization,false);
  assert.deepEqual(report.blocked,outstanding);
  assert.equal(live.criteria.length,15);
  assert.deepEqual(new Set(live.criteria.filter(row=>row.required).map(row=>row.id)),
    new Set(V1_REQUIRED_CRITERIA));
  assert.equal(live.criteria.filter(row=>!row.required)
    .every(row=>row.status==='blocked'),true);
  for(const row of live.criteria.filter(row=>row.status==='verified')) {
    assert.ok(row.evidence.length>0, row.id);
    assert.match(row.verification.sourceCommitSha,/^[a-f0-9]{40}$/, row.id);
  }
  const historical=evaluateV1Readiness(historicalNext0Ledger,'1.1.0-next.0');
  const historicalOutstanding=historicalNext0Ledger.criteria
    .filter(row=>row.required && row.status!=='verified')
    .map(row=>row.id);
  assert.equal(historical.publicationAuthorization,false);
  assert.equal(historical.autoPublish,false);
  assert.equal(historical.status,historicalOutstanding.length
    ? 'blocked' : 'eligible-for-manual-review');
  assert.equal(historicalNext0Ledger.criteria.some(row=>row.status==='verified'),true);
  const transferred=evaluateV1Readiness(historicalNext0Ledger,'1.1.0');
  assert.equal(transferred.status,'blocked');
  assert.ok(transferred.errors.some(error=>error.includes('shape/version/policy')));
  assert.notEqual(transferred.status,'eligible-for-manual-review');
  const transferredPatch=evaluateV1Readiness(historicalNext0Ledger,'1.1.1');
  assert.equal(transferredPatch.status,'blocked');
  assert.ok(transferredPatch.errors.some(error=>error.includes('shape/version/policy')));
  assert.notEqual(transferredPatch.status,'eligible-for-manual-review');
  const retired=evaluateV1Readiness(retiredNext1Ledger,'1.1.0-next.1');
  assert.equal(retired.status,'blocked');
  assert.equal(retired.publicationAuthorization,false);
  assert.ok(retired.blocked.includes('retired-release-version'));
  assert.ok(retired.errors.some(error=>error.includes('cannot be published')));
  assert.equal(retiredNext1Ledger.targetVersion,'1.1.0-next.1');
  assert.equal(retiredNext1Ledger.criteria.length,15);
  assert.equal(retiredNext1Ledger.criteria.every(row=>row.status==='blocked'),true);
  const retiredTransfer=evaluateV1Readiness(retiredNext1Ledger,'1.1.0');
  assert.equal(retiredTransfer.status,'blocked');
  assert.ok(retiredTransfer.errors.some(error=>error.includes('shape/version/policy')));
  const retiredPatchTransfer=evaluateV1Readiness(retiredNext1Ledger,'1.1.1');
  assert.equal(retiredPatchTransfer.status,'blocked');
  assert.ok(retiredPatchTransfer.errors.some(error=>error.includes('shape/version/policy')));
});

test('explicit unsigned stable 1.1.0 cannot reuse the published 1.0.0 ledger',()=>{
  const report=evaluateV1Readiness(unsignedStable(),'1.1.0');
  assert.deepEqual(report.errors,[]);
  assert.equal(report.status,'blocked');
  assert.deepEqual(new Set(report.blocked),new Set(V1_REQUIRED_CRITERIA));
  assert.equal(report.publicationAuthorization,false);
  const reused=evaluateV1Readiness(ledger,'1.1.0');
  assert.equal(reused.status,'blocked');
  assert.ok(reused.blocked.includes('package-version-not-1.0.0'));
  assert.ok(reused.errors.some(error=>error.includes('shape/version/policy')));
  assert.notEqual(reused.status,'eligible-for-manual-review');
});

test('explicit unsigned stable 1.1.1 cannot reuse published 1.0.0 or 1.1.0 ledgers',()=>{
  // Unsigned refusal is checked on an isolated fixture so a later
  // ledger-only signoff of the live 1.1.1 file can still pass this test.
  const dir=mkdtempSync(join(tmpdir(),'ei-unsigned-111-'));
  try {
    const fixturePath=join(dir,'1.1.1-readiness.json');
    writeFileSync(fixturePath,JSON.stringify(unsignedPatch()));
    const fixture=JSON.parse(readFileSync(fixturePath,'utf8'));
    const report=evaluateV1Readiness(fixture,'1.1.1');
    assert.deepEqual(report.errors,[]);
    assert.equal(report.status,'blocked');
    assert.deepEqual(new Set(report.blocked),new Set(V1_REQUIRED_CRITERIA));
    assert.equal(report.publicationAuthorization,false);
    assert.equal(report.autoPublish,false);
    assert.equal(fixture.criteria.every(row=>row.status==='blocked'),true);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
  const reusedV1=evaluateV1Readiness(ledger,'1.1.1');
  assert.equal(reusedV1.status,'blocked');
  assert.ok(reusedV1.blocked.includes('package-version-not-1.0.0'));
  assert.ok(reusedV1.errors.some(error=>error.includes('shape/version/policy')));
  const reusedStable=evaluateV1Readiness(stableLedger,'1.1.1');
  assert.equal(reusedStable.status,'blocked');
  assert.ok(reusedStable.errors.some(error=>error.includes('shape/version/policy')));
  assert.notEqual(reusedStable.status,'eligible-for-manual-review');
  assert.equal(patchLedger.targetVersion,'1.1.1');
  assert.equal(patchLedger.criteria.filter(row=>!row.required)
    .every(row=>row.status==='blocked'),true);
  const live=evaluateV1Readiness(patchLedger,'1.1.1');
  assert.deepEqual(live.errors,[]);
  assert.equal(live.publicationAuthorization,false);
  assert.equal(live.autoPublish,false);
  const signed=clone(patchLedger);
  for(const row of signed.criteria){
    if(!row.required)continue;
    row.status='verified';
    row.evidence=['https://example.invalid/review-fixture'];
    row.verification={
      reviewer:'test fixture, not a real signoff',
      date:'2026-12-23',
      procedure:'Synthetic signed-ledger regression fixture',
      sourceCommitSha:'a'.repeat(40),
    };
  }
  assert.equal(signed.criteria.filter(row=>row.required)
    .every(row=>row.status==='verified'),true);
  assert.equal(signed.criteria.filter(row=>!row.required)
    .every(row=>row.status==='blocked'),true);
  const after=evaluateV1Readiness(signed,'1.1.1');
  assert.deepEqual(after.errors,[]);
  assert.equal(after.status,'eligible-for-manual-review');
  assert.equal(after.publicationAuthorization,false);
  assert.equal(after.autoPublish,false);
  assert.deepEqual(after.blocked,[]);
});

test('unknown versions and a missing stable ledger fail closed',()=>{
  const unknown=evaluateV1Readiness(ledger,'9.9.9');
  assert.equal(unknown.status,'blocked');
  assert.ok(unknown.errors.some(error=>error.includes('Unknown release version')));
  assert.ok(unknown.blocked.includes('unknown-release-version'));
  for(const version of ['1.0.1','1.1.2','1.2.0','2.0.0']) {
    assert.equal(releaseContract(version),null,version);
    const rejected=evaluateV1Readiness(stableLedger,version);
    assert.equal(rejected.status,'blocked',version);
    assert.ok(rejected.blocked.includes('unknown-release-version'),version);
  }
  assert.equal(releaseContract('1.0.0').ledgerPath,'docs/releases/v1-readiness.json');
  assert.equal(releaseContract('1.1.0').ledgerPath,
    'docs/releases/1.1.0-readiness.json');
  assert.equal(releaseContract('1.1.0').kind,'stable-candidate');
  assert.equal(releaseContract('1.1.1').ledgerPath,
    'docs/releases/1.1.1-readiness.json');
  assert.equal(releaseContract('1.1.1').kind,'stable-candidate');
  assert.equal(releaseContract('1.1.0-next.0').ledgerPath,
    'docs/releases/1.1.0-next.0-readiness.json');
  assert.equal(releaseContract('1.1.0-next.1').ledgerPath,
    'docs/releases/1.1.0-next.1-readiness.json');
  assert.equal(releaseContract('1.1.0-next.1').kind,'retired');
  const dir=mkdtempSync(join(tmpdir(),'ei-release-'));
  try {
    writeFileSync(join(dir,'package.json'),JSON.stringify({version:'1.1.0'}));
    const missing=readV1Readiness(dir);
    assert.equal(missing.status,'blocked');
    assert.ok(missing.errors.some(error=>error.includes('Missing readiness ledger')));
    assert.equal(missing.autoPublish,false);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

test('forged, self-signed and legacy v1 attestations cannot authorize stable 1.1.0',()=>{
  const forged=unsignedStable();
  forged.criteria.find(row=>row.id==='full-explainability').status='verified';
  const rejected=evaluateV1Readiness(forged,'1.1.0');
  assert.equal(rejected.status,'blocked');
  assert.ok(rejected.errors.some(error=>error.includes('full-explainability')));

  const head='b'.repeat(40);
  const selfSigned=clone(ledger);
  for(const row of selfSigned.criteria) if(row.verification) {
    row.verification={...row.verification,sourceCommitSha:head};
  }
  const selfErrors=verifyV1ReviewedSource(selfSigned,head,args=>{
    if(args[0]==='rev-parse') return head;
    throw new Error('self-attestation must fail before ancestry');
  });
  assert.ok(selfErrors.some(error=>error.includes('prior commit')));

  const stolen=clone(ledger);
  stolen.targetVersion='1.1.0-next.0';
  const legacy=verifyV1ReviewedSource(stolen,head,args=>{
    if(args[0]==='rev-parse') return head;
    throw new Error('legacy v1 source must fail before diff');
  });
  assert.ok(legacy.some(error=>error.includes('reuses published v1.0.0 source identity')));
  assert.equal(evaluateV1Readiness(stolen,'1.1.0-next.0',
    {expectedSourceSha:head}).publicationAuthorization,false);

  const reusedNext=clone(unsignedStable());
  const reusedRow=reusedNext.criteria.find(row=>row.id==='host-contract-and-package');
  reusedRow.status='verified';
  reusedRow.evidence=['https://github.com/sarooo17/event-intelligence/issues/438'];
  reusedRow.verification={
    reviewer:'historical next.0 reviewer',
    date:'2026-12-02',
    procedure:'Must not transfer a published prerelease approval',
    sourceCommitSha:PUBLISHED_NEXT_0_RELEASE.reviewedSourceSha,
  };
  const reusedErrors=verifyV1ReviewedSource(reusedNext,head,args=>{
    if(args[0]==='rev-parse') return head;
    throw new Error('published next.0 source must fail before diff');
  });
  assert.ok(reusedErrors.some(error=>
    error.includes('reuses published 1.1.0-next.0 source identity')));
  const releaseSha=clone(reusedNext);
  releaseSha.criteria.find(row=>row.id==='host-contract-and-package')
    .verification.sourceCommitSha=PUBLISHED_NEXT_0_RELEASE.releaseCommitSha;
  const releaseErrors=verifyV1ReviewedSource(releaseSha,head,args=>{
    if(args[0]==='rev-parse') return head;
    throw new Error('published next.0 commit must fail before diff');
  });
  assert.ok(releaseErrors.some(error=>
    error.includes('reuses published 1.1.0-next.0 source identity')));

  assert.equal(ABANDONED_NEXT_1_RELEASE.status,'retired-unpublished');
  assert.equal(ABANDONED_NEXT_1_RELEASE.reviewedSourceSha,
    'd419776022cffb9c90bd972f90e6f7753dd00dc1');
  assert.equal(ABANDONED_NEXT_1_RELEASE.identicalTreeHeadSha,
    '0a8369ee2a5a099be200ffe9b6aa31e5748230e5');
  assert.equal(ABANDONED_NEXT_1_RELEASE.unmergedLedgerSha,
    '12ad83c8c52168b005efcd825638864ad0792fb2');
  for(const sha of [
    ABANDONED_NEXT_1_RELEASE.reviewedSourceSha,
    ABANDONED_NEXT_1_RELEASE.identicalTreeHeadSha,
    ABANDONED_NEXT_1_RELEASE.unmergedLedgerSha,
  ]) {
    const abandoned=unsignedStable();
    const abandonedRow=abandoned.criteria.find(item=>item.id==='host-contract-and-package');
    abandonedRow.status='verified';
    abandonedRow.evidence=['https://github.com/sarooo17/event-intelligence/issues/444'];
    abandonedRow.verification={
      reviewer:'abandoned next.1 reviewer',
      date:'2026-12-03',
      procedure:'Must not transfer a closed unmerged prerelease approval',
      sourceCommitSha:sha,
    };
    const abandonedErrors=verifyV1ReviewedSource(abandoned,head,args=>{
      if(args[0]==='rev-parse') return head;
      throw new Error('abandoned next.1 source must fail before ancestry');
    });
    assert.ok(abandonedErrors.some(error=>
      error.includes('reuses abandoned 1.1.0-next.1 source identity')),sha);
  }

  for(const sha of [
    PUBLISHED_STABLE_11_RELEASE.reviewedSourceSha,
    PUBLISHED_STABLE_11_RELEASE.releaseCommitSha,
  ]) {
    const reusedPublished=unsignedPatch();
    const reusedPublishedRow=reusedPublished.criteria.find(item=>item.id==='host-contract-and-package');
    reusedPublishedRow.status='verified';
    reusedPublishedRow.evidence=['https://github.com/sarooo17/event-intelligence/issues/447'];
    reusedPublishedRow.verification={
      reviewer:'published 1.1.0 reviewer',
      date:'2026-12-03',
      procedure:'Must not transfer a published stable 1.1.0 approval',
      sourceCommitSha:sha,
    };
    const reusedPublishedErrors=verifyV1ReviewedSource(reusedPublished,head,args=>{
      if(args[0]==='rev-parse') return head;
      throw new Error('published 1.1.0 source must fail before ancestry');
    });
    assert.ok(reusedPublishedErrors.some(error=>
      error.includes('reuses published 1.1.0 source identity')),sha);
  }
});

test('stable 1.1.0 signoff excludes only its ledger and still blocks partial approval',()=>{
  const reviewed='a'.repeat(40),head='b'.repeat(40),main='c'.repeat(40);
  const signed=unsignedStable();
  const row=signed.criteria.find(item=>item.id==='semantic-triage');
  row.status='verified';
  row.evidence=['https://github.com/sarooo17/event-intelligence/pull/410'];
  row.verification={reviewer:'independently-attributed reviewer',date:'2026-11-03',
    procedure:'Inspect the candidate source before any publication',
    sourceCommitSha:reviewed};
  const seen=[];
  const git=args=>{
    seen.push(args);
    if(args[0]==='rev-parse') return head;
    return '';
  };
  assert.deepEqual(verifyV1ReviewedSource(signed,head,git,main),[]);
  assert.ok(seen.some(args=>args.includes(
    ':(exclude)docs/releases/1.1.0-readiness.json')));
  assert.equal(seen.some(args=>args.includes(
    ':(exclude)docs/releases/1.1.0-next.1-readiness.json')),false);
  assert.equal(seen.some(args=>args.includes(
    ':(exclude)docs/releases/1.1.0-next.0-readiness.json')),false);
  assert.equal(seen.some(args=>args.includes(
    ':(exclude)docs/releases/v1-readiness.json')),false);
  const partial=evaluateV1Readiness(signed,'1.1.0',{expectedSourceSha:head});
  assert.equal(partial.status,'blocked');
  assert.equal(partial.autoPublish,false);
  assert.ok(partial.blocked.includes('host-contract-and-package'));
});

test('published v1 provenance is pinned to immutable commits and ignores candidate HEAD',()=>{
  assert.equal(PUBLISHED_V1_RELEASE.version,'1.0.0');
  assert.equal(PUBLISHED_V1_RELEASE.tag,'v1.0.0');
  assert.equal(PUBLISHED_V1_RELEASE.releaseCommitSha,
    'f15c8c5e6ffab55d5a3fddefee2c64d3738be68d');
  assert.equal(PUBLISHED_V1_RELEASE.reviewedSourceSha,
    '2964c2c0d0b0ff8a7a1a2ea20461c6deaee7fee2');
  assert.equal(PUBLISHED_V1_RELEASE.ledgerCommitSha,
    '3bd380e60b5ab54e392861241088045981428367');
  const calls=[];
  const git=args=>{
    calls.push(args.join(' '));
    if(args.join(' ').includes('HEAD')) throw new Error('candidate HEAD is not v1 proof');
    if(args[0]==='rev-parse') return PUBLISHED_V1_RELEASE.releaseCommitSha;
    if(args[0]==='show') return JSON.stringify({version:'1.0.0'});
    return '';
  };
  assert.deepEqual(verifyPublishedV1Provenance(ledger,git),[]);
  assert.equal(calls.some(call=>call.includes('HEAD')),false);

  const moved=verifyPublishedV1Provenance(ledger,args=>{
    if(args[0]==='rev-parse') return 'd'.repeat(40);
    if(args[0]==='show') return JSON.stringify({version:'1.0.0'});
    return '';
  });
  assert.ok(moved.some(error=>error.includes('tag does not match')));

  const edited=verifyPublishedV1Provenance(ledger,args=>{
    if(args[0]==='rev-parse') return PUBLISHED_V1_RELEASE.releaseCommitSha;
    if(args[0]==='diff' && args[2]===PUBLISHED_V1_RELEASE.ledgerCommitSha &&
       args[3]==='--') throw new Error('ledger bytes changed');
    if(args[0]==='show') return JSON.stringify({version:'1.0.0'});
    return '';
  });
  assert.ok(edited.some(error=>error.includes('Historical v1.0.0 readiness ledger differs')));

  const tampered=clone(ledger);
  tampered.criteria.find(row=>row.id==='full-explainability')
    .verification.sourceCommitSha='c'.repeat(40);
  const forged=verifyPublishedV1Provenance(tampered,git);
  assert.ok(forged.some(error=>error.includes('does not match immutable v1.0.0 attestation')));

  const relabeled=verifyPublishedV1Provenance(ledger,args=>{
    if(args[0]==='rev-parse') return PUBLISHED_V1_RELEASE.releaseCommitSha;
    if(args[0]==='show') return JSON.stringify({version:'1.1.0-next.0'});
    return '';
  });
  assert.ok(relabeled.some(error=>error.includes('package version mismatch')));
});

test('drifted source cannot be republished as 1.0.0',()=>{
  const head='b'.repeat(40);
  const reviewed=ledger.criteria.find(row=>row.required && row.status==='verified')
    .verification.sourceCommitSha;
  assert.equal(reviewed,PUBLISHED_V1_RELEASE.reviewedSourceSha);
  const errors=verifyV1ReviewedSource(ledger,head,args=>{
    if(args[0]==='rev-parse') return head;
    if(args[0]==='diff') throw new Error('development tree changed');
    return '';
  });
  assert.ok(errors.some(error=>error.includes('outside readiness ledger')));
  const report=evaluateV1Readiness(ledger,'1.1.0');
  assert.equal(report.status,'blocked');
  assert.ok(report.blocked.includes('package-version-not-1.0.0'));
});

function runReleaseCli(args,env={},root=fileURLToPath(new URL('..',import.meta.url))){
  try {
    const stdout=execFileSync(process.execPath,
      ['scripts/evidence/v1-release-readiness.mjs',...args],
      {encoding:'utf8',cwd:root,env:{...process.env,...env}});
    return {code:0,json:JSON.parse(stdout)};
  } catch(error) {
    return {code:error.status??1,json:JSON.parse(String(error.stdout??'{}'))};
  }
}

test('CLI publication fence handles unsigned, partial, fully signed and drifted stable 1.1.1 fixtures',()=>{
  const trackedLedgerUrl=new URL('../docs/releases/1.1.1-readiness.json',import.meta.url);
  const trackedBefore=readFileSync(trackedLedgerUrl);
  const root=mkdtempSync(join(tmpdir(),'ei-release-cli-111-'));
  const path='docs/releases/1.1.1-readiness.json';
  try {
    mkdirSync(join(root,'scripts/evidence'),{recursive:true});
    mkdirSync(join(root,'docs/releases'),{recursive:true});
    copyFileSync(new URL('../scripts/evidence/v1-release-readiness.mjs',import.meta.url),
      join(root,'scripts/evidence/v1-release-readiness.mjs'));
    writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.1.1'}));
    const fixture=unsignedPatch();
    assert.equal(fixture.targetVersion,'1.1.1');
    const writeLedger=()=>writeFileSync(join(root,path),JSON.stringify(fixture));
    writeLedger();
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
    git('init','-q');
    const commit=message=>{
      git('add','.');
      git('-c','user.name=Release fixture','-c','user.email=fixture@example.invalid',
        '-c','commit.gpgsign=false','commit','-qm',message);
      return git('rev-parse','HEAD');
    };
    const source=commit('unsigned fixture source');
    const check=(mode,head)=>runReleaseCli([mode],{
      EI_RELEASE_SOURCE_SHA:head,EI_RELEASE_REVIEWED_MAIN_SHA:source,
    },root);
    const assertBlocked=head=>{
      const report=check('--report',head);
      const preflight=check('--review-attestations',head);
      const strict=check('--strict',head);
      for(const result of [report,preflight]){
        assert.equal(result.code,0,JSON.stringify(result.json));
        assert.equal(result.json.status,'blocked');
        assert.equal(result.json.publicationAuthorization,false);
      }
      assert.equal(strict.code,1);
      assert.equal(strict.json.status,'blocked');
      assert.equal(strict.json.publicationAuthorization,false);
      assert.equal(strict.json.autoPublish,false);
    };
    assertBlocked(source);
    const required=fixture.criteria.filter(row=>row.required);
    const sign=row=>{
      row.status='verified';
      row.evidence=['https://example.invalid/review-fixture'];
      row.verification={reviewer:'test fixture, not a real signoff',
        date:'2026-12-23',procedure:'Synthetic regression fixture',sourceCommitSha:source};
    };
    assert.equal(required.length,9);
    sign(required[0]);
    writeLedger();
    assertBlocked(commit('partial fixture'));
    for(const row of required)sign(row);
    assert.equal(required.every(row=>row.verification.reviewer.includes('not a real signoff')),true);
    assert.equal(fixture.criteria.filter(row=>!row.required)
      .every(row=>row.status==='blocked'),true);
    writeLedger();
    const approved=commit('fully signed fixture');
    for(const mode of ['--report','--review-attestations','--strict']){
      const result=check(mode,approved);
      assert.equal(result.code,0,JSON.stringify(result.json));
      assert.equal(result.json.status,'eligible-for-manual-review');
      assert.equal(result.json.autoPublish,false);
      assert.equal(result.json.publicationAuthorization,false);
      assert.equal(result.json.candidateVersion,'1.1.1');
    }
    writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.1.1',drift:true}));
    const drifted=commit('non-ledger source drift');
    for(const mode of ['--review-attestations','--strict']){
      const result=check(mode,drifted);
      assert.equal(result.code,1);
      assert.equal(result.json.status,'blocked');
      assert.ok(result.json.errors.some(error=>error.includes('outside readiness ledger')));
      assert.equal(result.json.publicationAuthorization,false);
    }
    assert.deepEqual(readFileSync(trackedLedgerUrl),trackedBefore);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('CLI publication fence handles unsigned, partial, fully signed and drifted stable 1.1.0 fixtures',()=>{
  const trackedLedgerUrl=new URL('../docs/releases/1.1.0-readiness.json',import.meta.url);
  const trackedBefore=readFileSync(trackedLedgerUrl);
  const root=mkdtempSync(join(tmpdir(),'ei-release-cli-'));
  const path='docs/releases/1.1.0-readiness.json';
  try {
    mkdirSync(join(root,'scripts/evidence'),{recursive:true});
    mkdirSync(join(root,'docs/releases'),{recursive:true});
    copyFileSync(new URL('../scripts/evidence/v1-release-readiness.mjs',import.meta.url),
      join(root,'scripts/evidence/v1-release-readiness.mjs'));
    writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.1.0'}));
    const fixture=unsignedStable();
    assert.equal(fixture.targetVersion,'1.1.0');
    const writeLedger=()=>writeFileSync(join(root,path),JSON.stringify(fixture));
    writeLedger();
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
    git('init','-q');
    const commit=message=>{
      git('add','.');
      git('-c','user.name=Release fixture','-c','user.email=fixture@example.invalid',
        '-c','commit.gpgsign=false','commit','-qm',message);
      return git('rev-parse','HEAD');
    };
    const source=commit('unsigned fixture source');
    const check=(mode,head)=>runReleaseCli([mode],{
      EI_RELEASE_SOURCE_SHA:head,EI_RELEASE_REVIEWED_MAIN_SHA:source,
    },root);
    const assertBlocked=head=>{
      const report=check('--report',head);
      const preflight=check('--review-attestations',head);
      const strict=check('--strict',head);
      for(const result of [report,preflight]){
        assert.equal(result.code,0,JSON.stringify(result.json));
        assert.equal(result.json.status,'blocked');
        assert.equal(result.json.publicationAuthorization,false);
      }
      assert.equal(strict.code,1);
      assert.equal(strict.json.status,'blocked');
      assert.equal(strict.json.publicationAuthorization,false);
      assert.equal(strict.json.autoPublish,false);
    };
    assertBlocked(source);
    const required=fixture.criteria.filter(row=>row.required);
    const sign=row=>{
      row.status='verified';
      row.evidence=['https://example.invalid/review-fixture'];
      row.verification={reviewer:'test fixture, not a real signoff',
        date:'2026-11-03',procedure:'Synthetic regression fixture',sourceCommitSha:source};
    };
    assert.equal(required.length,9);
    sign(required[0]);
    writeLedger();
    assertBlocked(commit('partial fixture'));
    for(const row of required)sign(row);
    assert.equal(required.every(row=>row.verification.reviewer.includes('not a real signoff')),true);
    assert.equal(fixture.criteria.filter(row=>!row.required)
      .every(row=>row.status==='blocked'),true);
    writeLedger();
    const approved=commit('fully signed fixture');
    for(const mode of ['--report','--review-attestations','--strict']){
      const result=check(mode,approved);
      assert.equal(result.code,0,JSON.stringify(result.json));
      assert.equal(result.json.status,'eligible-for-manual-review');
      assert.equal(result.json.autoPublish,false);
      assert.equal(result.json.publicationAuthorization,false);
      assert.equal(result.json.candidateVersion,'1.1.0');
    }
    const shallow=mkdtempSync(join(tmpdir(),'ei-release-shallow-'));
    try {
      execFileSync('git',['clone','--depth','1','file://'+root,shallow],{encoding:'utf8'});
      const shallowHead=execFileSync('git',['rev-parse','HEAD'],
        {cwd:shallow,encoding:'utf8'}).trim();
      assert.equal(shallowHead,approved);
      assert.throws(()=>execFileSync('git',['rev-parse','HEAD^'],
        {cwd:shallow,encoding:'utf8'}));
      const shallowStrict=runReleaseCli(['--strict'],{
        EI_RELEASE_SOURCE_SHA:shallowHead,
      },shallow);
      assert.equal(shallowStrict.code,1,JSON.stringify(shallowStrict.json));
      assert.equal(shallowStrict.json.status,'blocked');
      assert.equal(shallowStrict.json.publicationAuthorization,false);
      assert.equal(shallowStrict.json.autoPublish,false);
      assert.ok(shallowStrict.json.errors.some(error=>
        error.includes('trusted main')||error.includes('Cannot verify')||
        error.includes('ancestor')||error.includes('outside readiness ledger')));
    } finally { rmSync(shallow,{recursive:true,force:true}); }
    writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.1.0',drift:true}));
    const drifted=commit('non-ledger source drift');
    for(const mode of ['--review-attestations','--strict']){
      const result=check(mode,drifted);
      assert.equal(result.code,1);
      assert.equal(result.json.status,'blocked');
      assert.ok(result.json.errors.some(error=>error.includes('outside readiness ledger')));
      assert.equal(result.json.publicationAuthorization,false);
    }
    assert.deepEqual(readFileSync(trackedLedgerUrl),trackedBefore);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('freshly signed retired 1.1.0-next.1 fixture stays blocked in strict mode',()=>{
  const root=mkdtempSync(join(tmpdir(),'ei-retired-cli-'));
  const ledgerPath='docs/releases/1.1.0-next.1-readiness.json';
  const tracked=readFileSync(new URL('../'+ledgerPath,import.meta.url));
  try {
    mkdirSync(join(root,'scripts/evidence'),{recursive:true});
    mkdirSync(join(root,'docs/releases'),{recursive:true});
    copyFileSync(new URL('../scripts/evidence/v1-release-readiness.mjs',import.meta.url),
      join(root,'scripts/evidence/v1-release-readiness.mjs'));
    writeFileSync(join(root,'package.json'),JSON.stringify({version:'1.1.0-next.1'}));
    const fixture=clone(retiredNext1Ledger);
    writeFileSync(join(root,ledgerPath),JSON.stringify(fixture));
    const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
    git('init','-q');
    const commit=message=>{
      git('add','.');
      git('-c','user.name=Release fixture','-c','user.email=fixture@example.invalid',
        '-c','commit.gpgsign=false','commit','-qm',message);
      return git('rev-parse','HEAD');
    };
    const source=commit('retired fixture source');
    for(const row of fixture.criteria) if(row.required){
      row.status='verified';
      row.evidence=['https://example.invalid/retired-fixture'];
      row.verification={reviewer:'test fixture, not a real signoff',
        date:'2026-12-03',procedure:'Synthetic retired-version regression fixture',
        sourceCommitSha:source};
    }
    writeFileSync(join(root,ledgerPath),JSON.stringify(fixture));
    const signed=commit('fresh retired signoff fixture');
    const inspected=JSON.parse(readFileSync(join(root,ledgerPath)));
    assert.equal(inspected.criteria.filter(row=>row.required && row.status==='verified').length,9);
    const strict=runReleaseCli(['--strict'],{
      EI_RELEASE_SOURCE_SHA:signed,EI_RELEASE_REVIEWED_MAIN_SHA:source,
    },root);
    assert.equal(strict.code,1,JSON.stringify(strict.json));
    assert.equal(strict.json.status,'blocked');
    assert.equal(strict.json.publicationAuthorization,false);
    assert.equal(strict.json.autoPublish,false);
    assert.ok(strict.json.blocked.includes('retired-release-version'));
    assert.ok(strict.json.errors.some(error=>error.includes('cannot be published')));
    assert.notEqual(strict.json.status,'eligible-for-manual-review');
    assert.deepEqual(readFileSync(new URL('../'+ledgerPath,import.meta.url)),tracked);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('published 1.1.0-next.0 provenance is pinned and cannot be relabeled',()=>{
  assert.equal(PUBLISHED_NEXT_0_RELEASE.version,'1.1.0-next.0');
  assert.equal(PUBLISHED_NEXT_0_RELEASE.npmDistTag,'next');
  assert.equal(PUBLISHED_NEXT_0_RELEASE.releaseCommitSha,
    'a66181733e81c79ad7f547b4b106e3520c13b39b');
  assert.equal(PUBLISHED_NEXT_0_RELEASE.reviewedSourceSha,
    '22e8bbe8954ae2ea6f2200112d337d5e330d8f72');
  const intact=args=>{
    if(args[0]==='diff') return '';
    if(args[0]==='show') return JSON.stringify({version:'1.1.0-next.0'});
    throw new Error('unexpected git command');
  };
  assert.deepEqual(verifyPublishedNext0Provenance(intact),[]);
  const relabeled=verifyPublishedNext0Provenance(args=>{
    if(args[0]==='diff') return '';
    if(args[0]==='show') return JSON.stringify({version:'1.1.0-next.1'});
    throw new Error('unexpected git command');
  });
  assert.ok(relabeled.some(error=>error.includes('package version mismatch')));
  const edited=verifyPublishedNext0Provenance(args=>{
    if(args[0]==='diff') throw new Error('historical bytes changed');
    if(args[0]==='show') return JSON.stringify({version:'1.1.0-next.0'});
    throw new Error('unexpected git command');
  });
  assert.ok(edited.some(error=>error.includes('differs from immutable publication commit')));
});

test('live strict publication follows outstanding rows and exact-source provenance',()=>{
  const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url)));
  const contract=releaseContract(pkg.version);
  const live=JSON.parse(readFileSync(new URL('../'+contract.ledgerPath,import.meta.url)));
  const outstanding=live.criteria
    .filter(row=>row.required && row.status!=='verified')
    .map(row=>row.id);
  const report=runReleaseCli(['--report']);
  assert.equal(report.code,0,JSON.stringify(report.json));
  assert.equal(report.json.candidateVersion,pkg.version);
  assert.equal(report.json.autoPublish,false);
  assert.equal(report.json.publicationAuthorization,false);
  assert.equal(report.json.status,outstanding.length
    ? 'blocked' : 'eligible-for-manual-review');
  assert.deepEqual(report.json.blocked,outstanding);
  const provenance=verifyV1ReviewedSource(live,head);
  const strict=runReleaseCli(['--strict'],{EI_RELEASE_SOURCE_SHA:head});
  assert.equal(strict.json.autoPublish,false);
  assert.equal(strict.json.publicationAuthorization,false);
  assert.equal(strict.json.candidateVersion,pkg.version);
  for(const id of outstanding) assert.ok(strict.json.blocked.includes(id),id);
  for(const error of provenance) assert.ok(strict.json.errors.includes(error),error);
  const publishable=outstanding.length===0 && provenance.length===0 &&
    strict.json.errors.length===0;
  if(publishable){
    assert.equal(strict.code,0,JSON.stringify(strict.json));
    assert.equal(strict.json.status,'eligible-for-manual-review');
  } else {
    assert.equal(strict.code,1,JSON.stringify(strict.json));
    assert.equal(strict.json.status,'blocked');
  }
});

test('live history keeps published v1 provenance intact without authorizing this tree',()=>{
  let tag='';
  try {
    tag=execFileSync('git',['rev-parse','v1.0.0^{commit}'],{encoding:'utf8'}).trim();
  } catch {
    return;
  }
  if(tag!==PUBLISHED_V1_RELEASE.releaseCommitSha) {
    assert.fail('v1.0.0 tag moved: '+tag);
  }
  assert.deepEqual(verifyPublishedV1Provenance(ledger),[]);
  const historical=runReleaseCli(['--historical']);
  assert.equal(historical.code,0,JSON.stringify(historical.json));
  assert.equal(historical.json.status,'historical-provenance-intact');
  assert.equal(historical.json.publicationAuthorization,false);
  assert.equal(historical.json.autoPublish,false);
  assert.notEqual(historical.json.status,'eligible-for-manual-review');
});


test('ledger-only PR can attest the current protected main source tip without self-signing',()=>{
  const main='a'.repeat(40),head='b'.repeat(40);
  const signed=unsignedStable();
  const row=signed.criteria.find(r=>r.id==='host-contract-and-package');
  row.status='verified';
  row.evidence=['https://github.com/sarooo17/event-intelligence/issues/42'];
  row.verification={reviewer:'independent reviewer',date:'2026-11-04',
    procedure:'Review frozen candidate source',sourceCommitSha:main};
  const git=args=>{
    if(args[0]==='rev-parse')return head;
    if(args[0]==='merge-base'||args[0]==='diff')return '';
    throw Error('Unexpected git command');
  };
  assert.deepEqual(verifyV1ReviewedSource(signed,head,git,main),[]);
  const drift=verifyV1ReviewedSource(signed,head,args=>{
    if(args[0]==='diff'&&args[3]===head)throw Error('non-ledger source change');
    return git(args);
  },main);
  assert.ok(drift.some(e=>e.includes('outside readiness ledger')));
  const self=verifyV1ReviewedSource(signed,main,args=>{
    if(args[0]==='rev-parse')return main;
    throw Error('self-attestation must fail before ancestry');
  },main);
  assert.ok(self.some(e=>e.includes('prior commit')));
});


test('published stable development audit protects immutable source, both refs and ledger',()=>{
  const release=PUBLISHED_STABLE_11_RELEASE;
  const historical=JSON.parse(readFileSync(new URL('../'+release.ledgerPath,import.meta.url)));
  const head='a'.repeat(40),main='b'.repeat(40);
  const calls=[];
  const git=args=>{
    calls.push(args);
    if(args[0]==='rev-parse') return args[1]==='HEAD'?head:release.releaseCommitSha;
    if(args[0]==='show') return JSON.stringify({version:release.version});
    if(args[0]==='merge-base'||args[0]==='diff') return '';
    throw Error('unexpected command');
  };
  assert.deepEqual(verifyPublishedStable11Provenance(historical,head,main,git),[]);
  for(const target of [head,main]){
    assert.ok(calls.some(args=>args[0]==='merge-base'&&args[3]===target));
    assert.ok(calls.some(args=>args[0]==='diff'&&args[3]===target&&
      args.at(-1)===release.ledgerPath));
    const drift=verifyPublishedStable11Provenance(historical,head,main,args=>{
      if(args[0]==='diff'&&args[3]===target) throw Error('changed ledger');
      return git(args);
    });
    assert.ok(drift.some(error=>error.includes('Historical v1.1.0 readiness ledger differs')));
  }
  const moved=verifyPublishedStable11Provenance(historical,head,main,args=>
    args[0]==='rev-parse'&&args[1]!== 'HEAD'?'c'.repeat(40):git(args));
  assert.ok(moved.some(error=>error.includes('tag does not match')));
  const wrong=structuredClone(historical);
  wrong.criteria.find(row=>row.required).verification.sourceCommitSha=head;
  assert.ok(verifyPublishedStable11Provenance(wrong,head,main,git)
    .some(error=>error.includes('signoff source mismatch')));
  assert.ok(verifyPublishedStable11Provenance(historical,'invalid',main,git).length);
});

test('published stable development audit passes on real history, never grants publication',()=>{
  const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
  // Local shallow or synthetic fixture clones cannot prove release history;
  // the explicit CI audit is mandatory and runs with fetch-depth 0.
  let tag;
  try { tag=execFileSync('git',['rev-parse','v1.1.0^{commit}'],{encoding:'utf8'}).trim(); }
  catch { return; }
  assert.equal(tag,PUBLISHED_STABLE_11_RELEASE.releaseCommitSha);
  const r=runReleaseCli(['--published-stable-development'],{
    EI_RELEASE_SOURCE_SHA:head,EI_RELEASE_REVIEWED_MAIN_SHA:head,
  });
  assert.equal(r.code,0,JSON.stringify(r.json));
  assert.equal(r.json.status,'historical-provenance-intact');
  assert.equal(r.json.publicationAuthorization,false);
  assert.equal(r.json.autoPublish,false);
  const invalid=runReleaseCli(['--published-stable-development'],{
    EI_RELEASE_SOURCE_SHA:head,EI_RELEASE_REVIEWED_MAIN_SHA:'invalid',
  });
  assert.equal(invalid.code,1);
});
