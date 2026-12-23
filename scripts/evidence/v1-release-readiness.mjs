import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

export const V1_REQUIRED_CRITERIA = Object.freeze([
  'host-contract-and-package',
  'security-revocation-and-tenant',
  'pg-retention-audit',
  'pg-chaos-recovery',
  'stored-state-upgrade',
  'packed-v1-and-breaking-notes',
  'downstream-pin-policy',
  // 2026-10-31 explicit product-owner SDK v1 scope: #48 and #49
  // are mandatory as bounded SDK contracts, not third-party certificates.
  'full-explainability',
  'semantic-triage',
]);
export const V1_OPTIONAL_CRITERIA = Object.freeze([
  // Product owner waived a SECOND developer under issue #42. Never mark
  // independent external adoption verified without actual external proof.
  'embedded-host-independent',
  // Real production/deployed-host claims are separate from generic SDK correctness.
  'security-independent-review',
  'pg-scale-measured',
  'external-source-finality',
  'provider-billing-and-cancel',
  'production-host-ha-slo',
]);

// Acceptance ownership is part of the v1 contract; an otherwise valid
// evidence URL for #42 must not silently certify a #45 security requirement.
export const V1_CRITERION_ISSUES = Object.freeze({
  'embedded-host-independent':42,
  'host-contract-and-package':42,
  'security-independent-review':317,
  'security-revocation-and-tenant':45,
  'pg-retention-audit':47,
  'pg-chaos-recovery':47,
  'pg-scale-measured':376,
  'stored-state-upgrade':50,
  'packed-v1-and-breaking-notes':50,
  'downstream-pin-policy':50,
  'full-explainability':48,
  'semantic-triage':49,
  'external-source-finality':376,
  'provider-billing-and-cancel':376,
  'production-host-ha-slo':376,
});

// Immutable published 1.0.0 identity. Later main commits are a different
// candidate and must not be folded into these signoffs. ledgerCommitSha is
// the protected-main commit that holds the post-publication ledger
// reattestation (ledger-only delta from reviewedSourceSha).
export const PUBLISHED_V1_RELEASE = Object.freeze({
  version:'1.0.0',
  tag:'v1.0.0',
  releaseCommitSha:'f15c8c5e6ffab55d5a3fddefee2c64d3738be68d',
  reviewedSourceSha:'2964c2c0d0b0ff8a7a1a2ea20461c6deaee7fee2',
  ledgerCommitSha:'3bd380e60b5ab54e392861241088045981428367',
  ledgerPath:'docs/releases/v1-readiness.json',
});

// Stable 1.1.0 has now been published. Its source approval is historical,
// not permission to publish any later development tree.
export const PUBLISHED_STABLE_11_RELEASE = Object.freeze({
  version:'1.1.0',
  tag:'v1.1.0',
  releaseCommitSha:'97b6512205367b027e418f20b73e77c802fd0816',
  reviewedSourceSha:'fb2f4c27e0831da6f38fadbeb659ad244ced83fe',
  ledgerPath:'docs/releases/1.1.0-readiness.json',
});

const PUBLISHED_V1_SOURCE_SHAS = new Set([
  PUBLISHED_V1_RELEASE.releaseCommitSha,
  PUBLISHED_V1_RELEASE.reviewedSourceSha,
  PUBLISHED_V1_RELEASE.ledgerCommitSha,
]);

const PUBLISHED_STABLE_11_SOURCE_SHAS = new Set([
  PUBLISHED_STABLE_11_RELEASE.releaseCommitSha,
  PUBLISHED_STABLE_11_RELEASE.reviewedSourceSha,
]);

// Immutable published npm `next` artifact. Its ledger and compatibility note
// stay historical. Later candidates must not reuse these source identities
// or republish this version.
export const PUBLISHED_NEXT_0_RELEASE = Object.freeze({
  version:'1.1.0-next.0',
  npmDistTag:'next',
  releaseCommitSha:'a66181733e81c79ad7f547b4b106e3520c13b39b',
  reviewedSourceSha:'22e8bbe8954ae2ea6f2200112d337d5e330d8f72',
  ledgerPath:'docs/releases/1.1.0-next.0-readiness.json',
  compatibilityPath:'docs/releases/1.1.0-next.0-compatibility.md',
});

const PUBLISHED_NEXT_0_SOURCE_SHAS = new Set([
  PUBLISHED_NEXT_0_RELEASE.releaseCommitSha,
  PUBLISHED_NEXT_0_RELEASE.reviewedSourceSha,
]);

// Abandoned unpublished 1.1.0-next.1 qualification. #445 recorded nine
// approvals against the frozen next.1 source and was closed unmerged.
// Those identities do not authorize stable 1.1.0, a revived next.1 publish,
// or any other version. The retired ledger file stays unsigned.
export const ABANDONED_NEXT_1_RELEASE = Object.freeze({
  version:'1.1.0-next.1',
  status:'retired-unpublished',
  reviewedSourceSha:'d419776022cffb9c90bd972f90e6f7753dd00dc1',
  identicalTreeHeadSha:'0a8369ee2a5a099be200ffe9b6aa31e5748230e5',
  unmergedLedgerSha:'12ad83c8c52168b005efcd825638864ad0792fb2',
  ledgerPath:'docs/releases/1.1.0-next.1-readiness.json',
  compatibilityPath:'docs/releases/1.1.0-next.1-compatibility.md',
});

const ABANDONED_NEXT_1_SOURCE_SHAS = new Set([
  ABANDONED_NEXT_1_RELEASE.reviewedSourceSha,
  ABANDONED_NEXT_1_RELEASE.identicalTreeHeadSha,
  ABANDONED_NEXT_1_RELEASE.unmergedLedgerSha,
]);

// Version-scoped release contracts. Membership is an exact string, not a
// SemVer range, and it does not authorize publication. Unknown versions,
// including 1.0.1, 1.1.2, 1.2.0 and 2.0.0, fail closed. 1.0.0 and
// 1.1.0-next.0 stay historical. 1.1.0-next.1 is retired and unsigned.
// Stable 1.1.0 has its own published ledger. Stable 1.1.1 has its own
// candidate ledger and inherits none of those signoffs.
const RELEASE_CONTRACTS = Object.freeze({
  '1.0.0':Object.freeze({
    kind:'published',
    ledgerPath:'docs/releases/v1-readiness.json',
  }),
  '1.1.0':Object.freeze({
    kind:'stable-candidate',
    ledgerPath:'docs/releases/1.1.0-readiness.json',
  }),
  '1.1.1':Object.freeze({
    kind:'stable-candidate',
    ledgerPath:'docs/releases/1.1.1-readiness.json',
  }),
  '1.1.0-next.0':Object.freeze({
    kind:'historical',
    ledgerPath:PUBLISHED_NEXT_0_RELEASE.ledgerPath,
  }),
  '1.1.0-next.1':Object.freeze({
    kind:'retired',
    ledgerPath:ABANDONED_NEXT_1_RELEASE.ledgerPath,
  }),
});

export function releaseContract(version) {
  if(version!=='1.0.0' && version!=='1.1.0' && version!=='1.1.1' &&
     version!=='1.1.0-next.0' && version!=='1.1.0-next.1') return null;
  switch(version) {
    case '1.0.0':
      return RELEASE_CONTRACTS['1.0.0'];
    case '1.1.0':
      return RELEASE_CONTRACTS['1.1.0'];
    case '1.1.1':
      return RELEASE_CONTRACTS['1.1.1'];
    case '1.1.0-next.0':
      return RELEASE_CONTRACTS['1.1.0-next.0'];
    case '1.1.0-next.1':
      return RELEASE_CONTRACTS['1.1.0-next.1'];
    default: {
      const unreachable=version;
      throw new Error('Unhandled release version '+unreachable);
    }
  }
}

function ledgerDiffExclude(ledger) {
  const contract=releaseContract(ledger?.targetVersion);
  return contract?.ledgerPath ?? PUBLISHED_V1_RELEASE.ledgerPath;
}

function validSignoffDate(date) {
  if(typeof date!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const timestamp=Date.parse(date+'T00:00:00.000Z');
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().slice(0,10)===date &&
    date<=new Date().toISOString().slice(0,10);
}

/**
 * Evidence ledger checker, not a substitute for independent reviewer
 * judgments. A ledger "verified" line must have a concrete evidence URL and
 * reviewer record; the checker never marks anything verified automatically.
 */
export function evaluateV1Readiness(ledger, packageVersion, { expectedSourceSha } = {}) {
  const expected = new Map([
    ...V1_REQUIRED_CRITERIA.map(id=>[id,true]),
    ...V1_OPTIONAL_CRITERIA.map(id=>[id,false]),
  ]);
  const errors=[];
  // An approved record must refer to the exact source tree being published.
  // The publish/release workflows derive this SHA from the checked-out Git
  // commit and do not trust a user-supplied issue or comment as the source.
  if (expectedSourceSha !== undefined &&
      (typeof expectedSourceSha !== 'string' ||
       !/^[0-9a-f]{40}$/.test(expectedSourceSha))) {
    errors.push('Invalid exact release source SHA');
  }
  const known=releaseContract(packageVersion)!==null;
  if(!known) errors.push('Unknown release version');
  // The ledger target must be the package version under evaluation.
  // A published 1.0.0 ledger cannot authorize any other version, and an
  // unknown version cannot inherit either contract.
  if (ledger?.schema !== 'event-intelligence.v1-readiness.v1' ||
      !known ||
      ledger?.targetVersion !== packageVersion ||
      ledger?.policy !== 'fail-closed-no-automatic-merge-or-publish' ||
      !Array.isArray(ledger?.criteria)) {
    errors.push('Invalid v1 readiness manifest shape/version/policy');
  }

  const seen=new Set();
  for(const row of Array.isArray(ledger?.criteria)?ledger.criteria:[]) {
    if(!row || typeof row!=='object' || typeof row.id!=='string' ||
       !expected.has(row.id) || seen.has(row.id)) {
      errors.push('Unknown/duplicate readiness criterion');
      continue;
    }
    seen.add(row.id);
    if(row.required!==expected.get(row.id) ||
      row.issue !== V1_CRITERION_ISSUES[row.id] ||
      !['blocked','verified'].includes(row.status) ||
      typeof row.note!=='string' || !row.note.trim() ||
      !Array.isArray(row.evidence)) {
      errors.push('Invalid criterion shape: '+row.id);
      continue;
    }
    if(row.status==='verified') {
      // No unverifiable green flags: manual signoff + concrete links required.
      if(!row.evidence.length ||
         !row.evidence.every(e=>typeof e==='string' &&
           /^https:\/\/[a-z0-9.-]+\/[^\s]+$/i.test(e)) ||
         !row.verification || typeof row.verification.reviewer!=='string' ||
         !row.verification.reviewer.trim() ||
         typeof row.verification.procedure!=='string' ||
         !row.verification.procedure.trim() ||
         !validSignoffDate(row.verification.date)) {
        errors.push('Verified criterion lacks independent/manual audit evidence: '+row.id);
      }
      if (expectedSourceSha !== undefined &&
          !/^[0-9a-f]{40}$/.test(row.verification?.sourceCommitSha??'')) {
        errors.push('Verified criterion lacks reviewed immutable source SHA: '+row.id);
      }
    }
  }
  for(const id of expected.keys()) if(!seen.has(id))errors.push('Missing criterion: '+id);

  const rows=Array.isArray(ledger?.criteria)?ledger.criteria.filter(row=>
    row && typeof row.id==='string' && expected.has(row.id)): [];
  const blocked=rows.filter(row=>row.required && row.status!=='verified')
    .map(row=>row.id);
  // Developing or publishing any non-1.0.0 tree under the published ledger
  // stays an explicit 1.0.0 failure, in addition to the version mismatch.
  if(ledger?.targetVersion==='1.0.0' && packageVersion!=='1.0.0') {
    blocked.push('package-version-not-1.0.0');
  }
  if(!known) blocked.push('unknown-release-version');
  if(errors.length) blocked.push('malformed-evidence-ledger');
  // Retired 1.1.0-next.1 stays readable for historical inspection. A fresh
  // signoff cannot make --strict eligible or authorize publication.
  if(releaseContract(packageVersion)?.kind==='retired'){
    blocked.push('retired-release-version');
    errors.push('Retired release version cannot be published');
  }

  return Object.freeze({
    schema:'event-intelligence.v1-readiness-report.v1',
    targetVersion:typeof packageVersion==='string'?packageVersion:null,
    candidateVersion:packageVersion,
    status:blocked.length ? 'blocked':'eligible-for-manual-review',
    // "eligible" is NOT proof of a safe release, nor an instruction to publish.
    autoPublish:false,
    publicationAuthorization:false,
    requiredCount:V1_REQUIRED_CRITERIA.length,
    optionalCount:V1_OPTIONAL_CRITERIA.length,
    blocked:Object.freeze(blocked),
    errors:Object.freeze(errors),
  });
}

/**
 * Ledger signoff changes must NOT require their own not-yet-existing commit
 * hash (a cryptographic fixed point). Each reviewer pins a *prior, reviewed*
 * source commit, and strict release checks that it is an ancestor of HEAD
 * with ZERO differences in the entire release tree except this ledger.
 * Therefore all runtime code, package identity, release notes, CI gates and
 * published files must already be frozen BEFORE signoff is recorded.
 *
 * runGit is injectable to test the guard without a local Git repository.
 * No untrusted shell interpolation, network access, source modification,
 * tag creation or package publication occurs.
 */
export function verifyV1ReviewedSource(ledger, headSha, runGit = args =>
  execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim(),
  trustedMainSha = headSha) {
  const errors=[];
  if (!/^[0-9a-f]{40}$/.test(headSha??'')) {
    return ['Invalid checked-out release source SHA'];
  }
  try {
    if (runGit(['rev-parse','HEAD'])!==headSha) {
      errors.push('Checked-out HEAD does not match immutable workflow source SHA');
      return errors;
    }
  } catch {
    return ['Cannot verify checked-out release Git HEAD'];
  }
  if(!/^[0-9a-f]{40}$/.test(trustedMainSha??'')){
    return ['Invalid trusted main source SHA'];
  }
  // A PR can add source commit C and attest it at D without ever
  // merging C to protected main. Validate each *signed* source against
  // the real checked-out origin/main. We intentionally do not require
  // current main to be an ancestor of a pending PR: main can legitimately
  // advance after the PR was branched, and unsigned PRs must not fail.
  const verifiedRequired=(ledger?.criteria??[]).filter(row=>
    row?.required===true && row?.status==='verified');
  for(const reviewedSha of new Set(verifiedRequired.map(row=>
    row.verification?.sourceCommitSha))) {
    if(!/^[0-9a-f]{40}$/.test(reviewedSha??'')){
      errors.push('Verified release row lacks immutable source SHA');
      continue;
    }
    if(ledger?.targetVersion!=='1.0.0' &&
       PUBLISHED_V1_SOURCE_SHAS.has(reviewedSha)) {
      errors.push('Candidate attestation reuses published v1.0.0 source identity: '+reviewedSha);
      continue;
    }
    // Published 1.1.0-next.0 approvals stay on that artifact. A later
    // version, including stable 1.1.0, cannot cite them as its own review.
    if(ledger?.targetVersion!=='1.0.0' &&
       ledger?.targetVersion!=='1.1.0-next.0' &&
       PUBLISHED_NEXT_0_SOURCE_SHAS.has(reviewedSha)) {
      errors.push('Candidate attestation reuses published 1.1.0-next.0 source identity: '+reviewedSha);
      continue;
    }
    // Closed unmerged next.1 approvals do not transfer onto 1.1.0 or any
    // other version, including an attempt to revive the retired prerelease.
    if(ABANDONED_NEXT_1_SOURCE_SHAS.has(reviewedSha)) {
      errors.push('Candidate attestation reuses abandoned 1.1.0-next.1 source identity: '+reviewedSha);
      continue;
    }
    // Published 1.1.0 approvals stay on that artifact. A later version,
    // including stable 1.1.1, cannot cite them as its own review.
    if(ledger?.targetVersion!=='1.1.0' &&
       PUBLISHED_STABLE_11_SOURCE_SHAS.has(reviewedSha)) {
      errors.push('Candidate attestation reuses published 1.1.0 source identity: '+reviewedSha);
      continue;
    }
    // The signed ledger cannot name the same commit it is checked out as.
    // Reviewers pin a prior commit; equality is a self-attestation.
    // A ledger-only PR may legitimately attest the current protected main
    // tip: it is a prior commit of PR HEAD, not self-attestation.
    if(reviewedSha===headSha) {
      errors.push('Reviewed release source must be a prior commit, not the attestation tip: '+reviewedSha);
      continue;
    }
    try {
      runGit(['merge-base','--is-ancestor',reviewedSha,trustedMainSha]);
    } catch {
      errors.push('Reviewed release source is not on trusted main baseline: '+reviewedSha);
      continue;
    }
    if(trustedMainSha!==headSha){
      try {
        runGit(['merge-base','--is-ancestor',reviewedSha,headSha]);
      } catch {
        errors.push('Reviewed release source is not an ancestor of PR HEAD: '+reviewedSha);
        continue;
      }
    }
    // Only this ledger can differ from the reviewed source. Check both
    // PR HEAD and trusted *current* main: if main advanced with new code
    // after review, fail now rather than minting a stale approval on merge.
    const exclude=ledgerDiffExclude(ledger);
    for(const target of new Set([headSha,trustedMainSha])){
      try {
        runGit(['diff','--quiet',reviewedSha,target,'--','.',
          ':(exclude)'+exclude]);
      } catch {
        errors.push('Release source differs from reviewed source outside readiness ledger: '+reviewedSha);
        break;
      }
    }
  }
  return errors;
}

/**
 * Prove the published 1.0.0 ledger and tag against their immutable commits.
 * This does not inspect the candidate HEAD. A later development tree may
 * change any other path; editing the historical ledger or moving v1.0.0 fails.
 * No tag is created and nothing is published.
 */
export function verifyPublishedV1Provenance(ledger, runGit = args =>
  execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()) {
  const errors=[];
  const release=PUBLISHED_V1_RELEASE;
  let tagSha='';
  try {
    tagSha=runGit(['rev-parse',release.tag+'^{commit}']);
  } catch {
    return ['Published v1.0.0 tag is not available'];
  }
  if(tagSha!==release.releaseCommitSha) {
    errors.push('Published v1.0.0 tag does not match immutable release commit');
  }
  try {
    runGit(['diff','--quiet',release.ledgerCommitSha,'--',release.ledgerPath]);
  } catch {
    errors.push('Historical v1.0.0 readiness ledger differs from immutable attestation commit');
  }
  const verifiedRequired=(Array.isArray(ledger?.criteria)?ledger.criteria:[])
    .filter(row=>row?.required===true && row?.status==='verified');
  if(!verifiedRequired.length) {
    errors.push('Published v1.0.0 ledger has no required signoffs to preserve');
  }
  for(const row of verifiedRequired) {
    const sha=row.verification?.sourceCommitSha;
    if(sha!==release.reviewedSourceSha) {
      errors.push('Historical signoff source SHA does not match immutable v1.0.0 attestation: '+(row.id??''));
    }
  }
  const reviewed=release.reviewedSourceSha;
  try {
    runGit(['merge-base','--is-ancestor',reviewed,release.ledgerCommitSha]);
  } catch {
    errors.push('Reviewed v1.0.0 source is not contained in immutable attestation: '+reviewed);
  }
  try {
    runGit(['merge-base','--is-ancestor',release.releaseCommitSha,reviewed]);
  } catch {
    errors.push('Immutable v1.0.0 release is not an ancestor of reviewed source: '+reviewed);
  }
  try {
    runGit(['diff','--quiet',reviewed,release.ledgerCommitSha,'--','.',
      ':(exclude)'+release.ledgerPath]);
  } catch {
    errors.push('Immutable v1.0.0 attestation differs outside readiness ledger: '+reviewed);
  }
  try {
    const raw=runGit(['show',release.releaseCommitSha+':package.json']);
    const version=JSON.parse(raw).version;
    if(version!==release.version) {
      errors.push('Immutable v1.0.0 tag package version mismatch');
    }
  } catch {
    errors.push('Cannot read package version from immutable v1.0.0 release');
  }
  return errors;
}

/**
 * Prove the published 1.1.0-next.0 ledger and compatibility note against
 * their immutable commit. This does not authorize stable 1.1.0, the retired
 * 1.1.0-next.1 candidate, a republish, or any other release. No tag is
 * created and nothing is published.
 */
export function verifyPublishedNext0Provenance(runGit = args =>
  execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()) {
  const errors=[];
  const release=PUBLISHED_NEXT_0_RELEASE;
  for(const file of [release.ledgerPath, release.compatibilityPath]) {
    try {
      runGit(['diff','--quiet',release.releaseCommitSha,'--',file]);
    } catch {
      errors.push('Historical 1.1.0-next.0 identity differs from immutable publication commit: '+file);
    }
  }
  try {
    const raw=runGit(['show',release.releaseCommitSha+':package.json']);
    const version=JSON.parse(raw).version;
    if(version!==release.version) {
      errors.push('Immutable 1.1.0-next.0 package version mismatch');
    }
  } catch {
    errors.push('Cannot read package version from immutable 1.1.0-next.0 commit');
  }
  return errors;
}

function blockedReleaseReport(version, error, blockedId) {
  return Object.freeze({
    schema:'event-intelligence.v1-readiness-report.v1',
    targetVersion:version,
    candidateVersion:version,
    status:'blocked',
    autoPublish:false,
    publicationAuthorization:false,
    requiredCount:V1_REQUIRED_CRITERIA.length,
    optionalCount:V1_OPTIONAL_CRITERIA.length,
    blocked:Object.freeze([blockedId]),
    errors:Object.freeze([error]),
  });
}

export function readV1Readiness(cwd = new URL('../../',import.meta.url), options = {}) {
  const root=typeof cwd==='string'?new URL('file://'+resolve(cwd)+'/'):cwd;
  const pkg=JSON.parse(readFileSync(new URL('package.json',root)));
  const version=options.version??pkg.version;
  const contract=releaseContract(version);
  if(!contract) {
    return evaluateV1Readiness({
      schema:'event-intelligence.v1-readiness.v1',
      targetVersion:version,
      policy:'fail-closed-no-automatic-merge-or-publish',
      criteria:[],
    }, version, options);
  }
  let ledger;
  try {
    ledger=JSON.parse(readFileSync(new URL(contract.ledgerPath,root)));
  } catch {
    return blockedReleaseReport(version,
      'Missing readiness ledger for version','missing-readiness-ledger');
  }
  return evaluateV1Readiness(ledger,version,options);
}

/**
 * Audit the published stable release independently of the development tree.
 * Only the immutable tag and ledger carry the old signoffs. Never use this
 * function for --strict or to approve a new release.
 */
export function verifyPublishedStable11Provenance(ledger, headSha, trustedMainSha,
  runGit = args => execFileSync('git',args,
    {encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()) {
  const release=PUBLISHED_STABLE_11_RELEASE;
  const errors=[];
  if(!/^[0-9a-f]{40}$/.test(headSha??'') ||
     !/^[0-9a-f]{40}$/.test(trustedMainSha??'')){
    return ['Invalid development HEAD or trusted main SHA'];
  }
  const check=(args,message)=>{
    try { runGit(args); } catch { errors.push(message); }
  };
  try {
    if(runGit(['rev-parse','HEAD'])!==headSha)
      errors.push('Checked-out HEAD does not match immutable workflow source SHA');
    if(runGit(['rev-parse',release.tag+'^{commit}'])!==release.releaseCommitSha)
      errors.push('Published v1.1.0 tag does not match immutable release commit');
    if(JSON.parse(runGit(['show',release.releaseCommitSha+':package.json'])).version
        !==release.version)
      errors.push('Immutable v1.1.0 package version mismatch');
  } catch {
    errors.push('Cannot verify immutable v1.1.0 release identity');
  }
  check(['merge-base','--is-ancestor',release.reviewedSourceSha,release.releaseCommitSha],
    'Reviewed v1.1.0 source is not an ancestor of its release');
  check(['diff','--quiet',release.reviewedSourceSha,release.releaseCommitSha,'--','.',
    ':(exclude)'+release.ledgerPath],
    'Published v1.1.0 source differs outside its readiness ledger');
  for(const target of new Set([headSha,trustedMainSha])){
    check(['merge-base','--is-ancestor',release.releaseCommitSha,target],
      'Published v1.1.0 release is not an ancestor of '+target);
    check(['diff','--quiet',release.releaseCommitSha,target,'--',release.ledgerPath],
      'Historical v1.1.0 readiness ledger differs from immutable publication: '+target);
  }
  check(['diff','--quiet',headSha,'--',release.ledgerPath],
    'Working tree v1.1.0 readiness ledger differs from checked-out source');
  const shape=evaluateV1Readiness(ledger,release.version);
  errors.push(...shape.errors);
  if(shape.status!=='eligible-for-manual-review')
    errors.push('Immutable stable v1.1.0 ledger lacks its required approvals');
  for(const row of Array.isArray(ledger?.criteria)?ledger.criteria:[]){
    if(row?.required===true && row.verification?.sourceCommitSha!==release.reviewedSourceSha)
      errors.push('Historical stable v1.1.0 signoff source mismatch: '+row.id);
  }
  return errors;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const mode=process.argv[2]??'--report';
  if(!['--report','--strict','--review-attestations','--historical','--published-stable-development'].includes(mode) ||
      process.argv.length>3) {
    console.error('Usage: node scripts/evidence/v1-release-readiness.mjs [--report|--strict|--review-attestations|--historical|--published-stable-development]');
    process.exitCode=2;
  } else if(mode==='--published-stable-development') {
    // Explicit, non-publishing post-release development audit. It is not
    // selected by --strict or the manual publication workflows.
    let ledger=null;
    try {
      ledger=JSON.parse(readFileSync(new URL(
        '../../'+PUBLISHED_STABLE_11_RELEASE.ledgerPath,import.meta.url)));
    } catch { /* missing ledger fails closed below */ }
    const errors=ledger
      ? verifyPublishedStable11Provenance(ledger,process.env.EI_RELEASE_SOURCE_SHA,
          process.env.EI_RELEASE_REVIEWED_MAIN_SHA)
      : ['Missing published v1.1.0 readiness ledger'];
    console.log(JSON.stringify({
      schema:'event-intelligence.v1-readiness-report.v1',
      role:'published-stable-development-audit',
      targetVersion:'1.1.0',
      status:errors.length?'blocked':'historical-provenance-intact',
      autoPublish:false,publicationAuthorization:false,
      blocked:errors.length?['historical-provenance-failed']:[],errors,
    },null,2));
    if(errors.length) process.exitCode=1;
  } else if(mode==='--historical') {
    // Published 1.0.0 provenance is independent of the candidate package
    // version and of candidate HEAD. Intact history is not authorization
    // to publish the tree under evaluation.
    let ledger=null;
    try {
      ledger=JSON.parse(readFileSync(new URL(
        '../../docs/releases/v1-readiness.json',import.meta.url)));
    } catch { /* missing ledger fails closed below */ }
    const shapeErrors=ledger
      ? evaluateV1Readiness(ledger,'1.0.0').errors
      : ['Missing published v1.0.0 readiness ledger'];
    const provenance=ledger
      ? verifyPublishedV1Provenance(ledger)
      : ['Missing published v1.0.0 readiness ledger'];
    const next0Provenance=verifyPublishedNext0Provenance();
    const errors=[...shapeErrors,...provenance,...next0Provenance];
    const released={
      schema:'event-intelligence.v1-readiness-report.v1',
      role:'published-v1-historical-provenance',
      targetVersion:'1.0.0',
      candidateVersion:'1.0.0',
      status:errors.length?'blocked':'historical-provenance-intact',
      autoPublish:false,
      publicationAuthorization:false,
      blocked:errors.length?['historical-provenance-failed']:[],
      errors,
    };
    console.log(JSON.stringify(released,null,2));
    if(errors.length) process.exitCode=1;
  } else {
    // --review-attestations is a source-provenance preflight for an
    // incremental ledger (e.g. 5/9 gates). It NEVER converts a blocked
    // release into an eligible one. --strict requires every mandatory row
    // and still runs exact-source provenance when rows remain outstanding.
    // Missing Git history, including a shallow checkout, fails closed.
    // A retired version stays blocked even when its rows are signed.
    const reviewSource=mode!=='--report';
    const expectedSha=process.env.EI_RELEASE_SOURCE_SHA??'';
    const root=new URL('../../',import.meta.url);
    const report=readV1Readiness(root,
      reviewSource ? {expectedSourceSha:expectedSha} : {});
    let released=report;
    if(reviewSource){
      const pkg=JSON.parse(readFileSync(new URL('package.json',root)));
      const contract=releaseContract(pkg.version);
      let ledger=null;
      if(contract){
        try {
          ledger=JSON.parse(readFileSync(new URL(contract.ledgerPath,root)));
        } catch { ledger=null; }
      }
      if(ledger){
        // On PRs GitHub supplies a trusted BASE SHA; this value is not
        // derived from the untrusted PR or ledger contents.
        // --strict runs on source-frozen main; its trusted baseline is HEAD.
        const trustedMain=mode==='--review-attestations'
          ? (process.env.EI_RELEASE_REVIEWED_MAIN_SHA??null)
          : expectedSha;
        const provenanceErrors=verifyV1ReviewedSource(
          ledger,expectedSha,undefined,trustedMain);
        if(provenanceErrors.length){
          released={...released,status:'blocked',autoPublish:false,
            publicationAuthorization:false,
            blocked:[...released.blocked,'reviewed-source-code-drift'],
            errors:[...released.errors,...provenanceErrors]};
        }
      }
    }
    console.log(JSON.stringify(released,null,2));
    if(released.errors.length ||
       (mode==='--strict' && released.status!=='eligible-for-manual-review')){
      process.exitCode=1;
    }
  }
}
