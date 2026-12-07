import {createHash} from 'node:crypto';
import {getExperimentalSignatureSuite} from './crypto-experimental-suites.mjs';
import {verifyExperimentalEvidence,verifyPolicyBoundExperimentalEvidence} from './crypto-envelope-v2.mjs';

// Private offline prototype. The host MUST authenticate the exact history
// head digest/revision, authority high-water mark and observation digest
// independently, including freshness
// and order semantics. This module does not discover or authenticate roots,
// establish UTC time, or authorize new signing, replay, renewal or deployment.
const HASH=/^[a-f0-9]{96}$/;
const ID=/^[A-Za-z0-9._:-]{1,128}$/;
const SCOPE=/^[A-Za-z0-9._:/-]{1,240}$/;
const PURPOSES=new Set(['audit-archive','mcp-occurrence-archive']);
const MAX_HISTORY=128,MAX_KEYS=64,MAX_BYTES=2*1024*1024;
const hash=value=>createHash('sha384').update(value).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value),'utf8');
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const valid=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const bounded=(value,max)=>Buffer.isBuffer(value)&&value.length>0&&value.length<=max;
const sequence=value=>Number.isSafeInteger(value)&&value>0;
const refuse=()=>{throw new TypeError('Invalid pinned policy history or observation');};

function canonicalInput(bytes,max){
  if(!bounded(bytes,max))refuse();
  const copy=Buffer.from(bytes);
  const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(copy));
  return {copy,parsed};
}

function parseHistory(historyBytes,trust){
  if(!exact(trust,['purpose','scopeId','headDigest','headRevision','asOfSequence'])||
    !PURPOSES.has(trust.purpose)||!valid(trust.scopeId,SCOPE)||
    !valid(trust.headDigest,HASH)||!sequence(trust.headRevision)||
    !sequence(trust.asOfSequence))refuse();
  const {copy,parsed}=canonicalInput(historyBytes,MAX_BYTES);
  if(!Array.isArray(parsed)||parsed.length<1||parsed.length>MAX_HISTORY||
    parsed.length!==trust.headRevision)refuse();
  const revisions=[],known=new Map(),fingerprints=new Set();
  let predecessor=null,previousSequence=0;
  for(let i=0;i<parsed.length;i++){
    const row=parsed[i];
    if(!exact(row,['schema','purpose','scopeId','revision','sequence','previousDigest','keys'])||
      row.schema!=='ei.experimental.policy-revision.v1'||row.purpose!==trust.purpose||
      row.scopeId!==trust.scopeId||row.revision!==i+1||
      !sequence(row.sequence)||row.sequence<=previousSequence||row.previousDigest!==predecessor||
      !Array.isArray(row.keys)||row.keys.length<1||row.keys.length>MAX_KEYS)refuse();
    const seen=new Set(),keys=[];
    let priorId='';
    for(const entry of row.keys){
      if(!exact(entry,['keyId','algorithm','publicKeyPem','status'])||
        !valid(entry.keyId,ID)||entry.keyId<=priorId||
        typeof entry.publicKeyPem!=='string'||entry.publicKeyPem.length>16384||
        !['active','retired','revoked','compromised'].includes(entry.status))refuse();
      priorId=entry.keyId;
      const suite=getExperimentalSignatureSuite(entry.algorithm);
      const key=suite.parsePublicKey(entry.publicKeyPem);
      const keyFingerprint=hash(key.export({format:'der',type:'spki'}));
      const prior=known.get(entry.keyId);
      if(prior){
        if(prior.algorithm!==entry.algorithm||prior.keyFingerprint!==keyFingerprint)refuse();
        const allowed={active:['active','retired','revoked','compromised'],
          retired:['retired','revoked','compromised'],revoked:['revoked','compromised'],
          compromised:['compromised']};
        if(!allowed[prior.status].includes(entry.status))refuse();
      }else if(entry.status!=='active'||fingerprints.has(keyFingerprint))refuse();
      const item={keyId:entry.keyId,algorithm:entry.algorithm,publicKeyPem:entry.publicKeyPem,status:entry.status};
      // A retired/revoked key's first inactive sequence is a conservative
      // cutoff. Compromise is never cleared by subsequent observations.
      known.set(entry.keyId,{algorithm:entry.algorithm,keyFingerprint,status:entry.status,
        inactiveAt:prior?.inactiveAt??(entry.status==='active'?null:row.sequence)});
      fingerprints.add(keyFingerprint);seen.add(entry.keyId);keys.push(item);
    }
    if(known.size!==seen.size||known.size>MAX_KEYS)refuse(); // no history erasure
    const active=keys.filter(k=>k.status==='active');
    // Permit an authenticated emergency suspension of all signing keys.
    // An empty active set cannot verify any new observation; historical
    // revisions remain available subject to the known lifecycle status.
    if(active.length>4)refuse();
    const canonical={schema:row.schema,purpose:row.purpose,scopeId:row.scopeId,
      revision:row.revision,sequence:row.sequence,previousDigest:row.previousDigest,keys};
    const digest=hash(encode(canonical));
    revisions.push({canonical,digest,policy:{purpose:row.purpose,scopeId:row.scopeId,
      requiredSigners:active.map(({algorithm,keyId,publicKeyPem})=>({algorithm,keyId,publicKeyPem}))}});
    predecessor=digest;previousSequence=row.sequence;
  }
  if(predecessor!==trust.headDigest||previousSequence>trust.asOfSequence||
    !encode(revisions.map(x=>x.canonical)).equals(copy))refuse();
  return {revisions,known};
}

// Cryptographic validity is deliberately separate from historical trust.
// The caller supplies independent pins, not hashes copied from the candidate
// archive. A successful result grants historical inspection only.
function verifyPinnedHistory({
  historyBytes,trust,observationBytes,observationDigest,envelope,payload,checkpoint,
}={},policyBound){
  const result={verified:false,historicalOnly:true,authorizedToSignOrReplay:false};
  try{
    if(!valid(observationDigest,HASH)||!bounded(envelope,32768)||!bounded(checkpoint,65536))return result;
    const {revisions,known}=parseHistory(historyBytes,trust);
    const {copy,parsed:o}=canonicalInput(observationBytes,8192);
    if(hash(copy)!==observationDigest||
       !exact(o,['schema','purpose','scopeId','policyRevision','policyDigest','sequence',
         'envelopeDigest','checkpointDigest'])||
       o.schema!=='ei.experimental.evidence-observation.v1'||o.purpose!==trust.purpose||
       o.scopeId!==trust.scopeId||!sequence(o.policyRevision)||!sequence(o.sequence)||
       !valid(o.policyDigest,HASH)||o.envelopeDigest!==hash(envelope)||
       o.checkpointDigest!==hash(checkpoint))return result;
    const revision=revisions[o.policyRevision-1],next=revisions[o.policyRevision];
    if(!revision||revision.policy.requiredSigners.length===0||revision.digest!==o.policyDigest||o.sequence<revision.canonical.sequence||
      (next&&o.sequence>=next.canonical.sequence))return result;
    // asOfSequence is the independently authenticated high-water mark of
    // the same ordered authority domain, not the last key rotation sequence.
    // The host must prove the policy head is complete/current at that mark.
    if(o.sequence>trust.asOfSequence)return result;
    const canonical={schema:o.schema,purpose:o.purpose,scopeId:o.scopeId,
      policyRevision:o.policyRevision,policyDigest:o.policyDigest,sequence:o.sequence,
      envelopeDigest:o.envelopeDigest,checkpointDigest:o.checkpointDigest};
    if(!encode(canonical).equals(copy))return result;
    for(const signer of revision.policy.requiredSigners){
      const status=known.get(signer.keyId);
      if(!status||status.status==='compromised'||
         (status.inactiveAt!==null&&o.sequence>=status.inactiveAt))return result;
    }
    const policy=policyBound?{...revision.policy,revision:revision.canonical.revision,
      revisionDigest:revision.digest}:revision.policy;
    const verify=policyBound?verifyPolicyBoundExperimentalEvidence:verifyExperimentalEvidence;
    if(!verify({envelope,payload,checkpoint,policy}))return result;
    return {...result,verified:true,policyRevision:o.policyRevision};
  }catch{return result;}
}


// Separate experimental authority record, not an archive signature. A
// trusted host pins BOTH the authority key and the latest record digest in
// independently protected state. Authentication alone cannot detect an old
// but valid record if that external anti-rollback state is lost.
function verifyAnchoredHistory({
  historyBytes,anchorBytes,authorityPolicy,observationBytes,envelope,payload,checkpoint,
}={},policyBound){
  const failed={verified:false,historicalOnly:true,authorizedToSignOrReplay:false};
  try{
    if(!exact(authorityPolicy,['purpose','scopeId','keyId','algorithm','publicKeyPem',
      'expectedAnchorDigest','minimumSequence'])||
      !PURPOSES.has(authorityPolicy.purpose)||!valid(authorityPolicy.scopeId,SCOPE)||
      !valid(authorityPolicy.keyId,ID)||!valid(authorityPolicy.expectedAnchorDigest,HASH)||
      !sequence(authorityPolicy.minimumSequence)||typeof authorityPolicy.publicKeyPem!=='string'||
      authorityPolicy.publicKeyPem.length>16384)return failed;
    const {copy,parsed:a}=canonicalInput(anchorBytes,32768);
    if(hash(copy)!==authorityPolicy.expectedAnchorDigest||
      !exact(a,['schema','purpose','scopeId','authorityKeyId','authorityAlgorithm',
        'authorityFingerprint','headDigest','headRevision','asOfSequence','observationDigest','signature'])||
      a.schema!=='ei.experimental.history-authority-anchor.v1'||
      a.purpose!==authorityPolicy.purpose||a.scopeId!==authorityPolicy.scopeId||
      a.authorityKeyId!==authorityPolicy.keyId||a.authorityAlgorithm!==authorityPolicy.algorithm||
      !valid(a.headDigest,HASH)||!valid(a.observationDigest,HASH)||
      !sequence(a.headRevision)||!sequence(a.asOfSequence)||
      a.asOfSequence<authorityPolicy.minimumSequence)return failed;
    const suite=getExperimentalSignatureSuite(authorityPolicy.algorithm);
    const key=suite.parsePublicKey(authorityPolicy.publicKeyPem);
    const fingerprint=hash(key.export({format:'der',type:'spki'}));
    if(a.authorityFingerprint!==fingerprint||typeof a.signature!=='string'||
       a.signature.length!==4*Math.ceil(suite.signatureBytes/3))return failed;
    const sig=Buffer.from(a.signature,'base64');
    if(sig.length!==suite.signatureBytes||sig.toString('base64')!==a.signature)return failed;
    const transcript={schema:a.schema,purpose:a.purpose,scopeId:a.scopeId,
      authorityKeyId:a.authorityKeyId,authorityAlgorithm:a.authorityAlgorithm,
      authorityFingerprint:a.authorityFingerprint,headDigest:a.headDigest,
      headRevision:a.headRevision,asOfSequence:a.asOfSequence,observationDigest:a.observationDigest};
    if(!encode({...transcript,signature:a.signature}).equals(copy)||
      !suite.verify(encode(transcript),key,sig))return failed;
    const trust={purpose:a.purpose,scopeId:a.scopeId,headDigest:a.headDigest,
      headRevision:a.headRevision,asOfSequence:a.asOfSequence};
    // Require distinct material from EVERY current or historical evidence key,
    // even if the authority attempts to use a different key ID.
    const {known}=parseHistory(historyBytes,trust);
    if([...known.values()].some(entry=>entry.keyFingerprint===fingerprint))return failed;
    return verifyPinnedHistory({historyBytes,trust,observationBytes,
      observationDigest:a.observationDigest,envelope,payload,checkpoint},policyBound);
  }catch{return failed;}
}


// The caller chooses the private profile, not the candidate bytes. A
// freshly authenticated observation cannot change the signed policy
// revision of a policy-bound envelope or permit fallback to legacy.
export function verifyPinnedHistoricalEvidence(input){
  return verifyPinnedHistory(input,false);
}
export function verifyPolicyBoundPinnedHistoricalEvidence(input){
  return verifyPinnedHistory(input,true);
}
export function verifyAuthorityAnchoredHistoricalEvidence(input){
  return verifyAnchoredHistory(input,false);
}
export function verifyPolicyBoundAuthorityAnchoredHistoricalEvidence(input){
  return verifyAnchoredHistory(input,true);
}
