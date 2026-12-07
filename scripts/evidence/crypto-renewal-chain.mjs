import {createHash} from 'node:crypto';
import {verifyAuthorityAnchoredHistoricalEvidence,verifyPolicyBoundAuthorityAnchoredHistoricalEvidence} from './crypto-pinned-history.mjs';

// Private verification-only experiment. A trusted host supplies the exact
// latest authority frontier and independently authenticated chain pins.
// Renewal is additional evidence over original immutable bytes, not a
// migration, permission to replay, or proof of historical UTC time.
const SHA=/^[a-f0-9]{96}$/;
const MAX_RENEWALS=8;
const digest=value=>createHash('sha384').update(value).digest('hex');
const encode=value=>Buffer.from(JSON.stringify(value),'utf8');
const validHash=value=>typeof value==='string'&&SHA.test(value);
const positive=value=>Number.isSafeInteger(value)&&value>0;
const bounded=(value,max)=>Buffer.isBuffer(value)&&value.length>0&&value.length<=max;
const exact=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
const decode=bytes=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));

/**
 * Verify the original and every renewal under one authenticated current
 * policy-history frontier. Each renewal signs a domain-separated link
 * payload, independently derived from the exact previous evidence bytes.
 * All authority anchors must refer to the SAME current policy head and
 * high-water sequence, so a later-known compromise cannot be hidden behind
 * an old otherwise valid authority signature. The external pin list fixes
 * chain length, order and anchor identity, not merely a candidate's claimed
 * terminal digest. The host must authenticate these pins out of band.
 */
function verifyRenewalChain({
  historyBytes,authorityTrust,chainTrust,origin,renewals,payload,checkpoint,
}={},policyBound){
  const failed={verified:false,historicalOnly:true,authorizedToSignOrReplay:false};
  try{
    if(!exact(authorityTrust,['purpose','scopeId','keyId','algorithm','publicKeyPem',
      'headDigest','headRevision','asOfSequence'])||
      !validHash(authorityTrust.headDigest)||!positive(authorityTrust.headRevision)||
      !positive(authorityTrust.asOfSequence)||
      !exact(chainTrust,['anchorDigests','headEnvelopeDigest'])||
      !validHash(chainTrust.headEnvelopeDigest)||
      !Array.isArray(renewals)||renewals.length<1||renewals.length>MAX_RENEWALS||
      !Array.isArray(chainTrust.anchorDigests)||chainTrust.anchorDigests.length!==renewals.length+1||
      !chainTrust.anchorDigests.every(validHash)||
      new Set(chainTrust.anchorDigests).size!==chainTrust.anchorDigests.length||
      !bounded(payload,64*1024*1024)||!bounded(checkpoint,65536)||
      !bounded(historyBytes,2*1024*1024))return failed;
    const records=[origin,...renewals];
    if(records.some(record=>!exact(record,['envelope','observationBytes','anchorBytes'])||
      !bounded(record.envelope,32768)||!bounded(record.observationBytes,8192)||
      !bounded(record.anchorBytes,32768)))return failed;
    if(digest(records.at(-1).envelope)!==chainTrust.headEnvelopeDigest)return failed;
    const originalEnvelopeDigest=digest(origin.envelope);
    const originalObservationDigest=digest(origin.observationBytes);
    const originalPayloadDigest=digest(payload),originalCheckpointDigest=digest(checkpoint);
    let previousSequence=0,previousRevision=0;
    for(let i=0;i<records.length;i++){
      const record=records[i],anchor=decode(record.anchorBytes);
      if(anchor?.headDigest!==authorityTrust.headDigest||
        anchor.headRevision!==authorityTrust.headRevision||
        anchor.asOfSequence!==authorityTrust.asOfSequence)return failed;
      const previous=records[i-1];
      const link=i===0?payload:encode({
        schema:'ei.experimental.evidence-renewal.v1',
        purpose:authorityTrust.purpose,scopeId:authorityTrust.scopeId,ordinal:i,
        originalPayloadDigest,originalCheckpointDigest,originalEnvelopeDigest,originalObservationDigest,
        predecessorEnvelopeDigest:digest(previous.envelope),
        predecessorObservationDigest:digest(previous.observationBytes),
      });
      const verify=policyBound?verifyPolicyBoundAuthorityAnchoredHistoricalEvidence:verifyAuthorityAnchoredHistoricalEvidence;
      const result=verify({
        historyBytes,anchorBytes:record.anchorBytes,observationBytes:record.observationBytes,
        envelope:record.envelope,payload:link,checkpoint,
        authorityPolicy:{purpose:authorityTrust.purpose,scopeId:authorityTrust.scopeId,
          keyId:authorityTrust.keyId,algorithm:authorityTrust.algorithm,publicKeyPem:authorityTrust.publicKeyPem,
          expectedAnchorDigest:chainTrust.anchorDigests[i],minimumSequence:authorityTrust.asOfSequence},
      });
      if(!result.verified)return failed;
      const observation=decode(record.observationBytes);
      if(!positive(observation.sequence)||observation.sequence<=previousSequence||
        result.policyRevision<previousRevision)return failed;
      previousSequence=observation.sequence;previousRevision=result.policyRevision;
    }
    return {...failed,verified:true,renewals:renewals.length,headEnvelopeDigest:chainTrust.headEnvelopeDigest};
  }catch{return failed;}
}


// Every record in a chain must use the explicitly selected profile.
// Mixed-profile migrations are deliberately outside this experiment.
export function verifyExperimentalRenewalChain(input){
  return verifyRenewalChain(input,false);
}
export function verifyPolicyBoundExperimentalRenewalChain(input){
  return verifyRenewalChain(input,true);
}
