import {createHash,createPublicKey} from 'node:crypto';
import {getExperimentalSignatureSuite} from './crypto-experimental-suites.mjs';

// Experimental byte-authentication format; not a public SDK export or an
// archive-completeness proof. The host supplies independent trusted policy,
// checkpoint bytes and the original payload. No sender-driven negotiation.
const SCHEMA='ei.crypto-evidence.v2';
const POLICY_BOUND_SCHEMA='ei.crypto-evidence.policy-bound.v1';
const PURPOSES=new Set(['audit-archive','mcp-occurrence-archive']);
const MAX_PAYLOAD=64*1024*1024;
const MAX_CHECKPOINT=64*1024;
const MAX_ENVELOPE=32*1024;
const MAX_SIGNERS=4;
const id=x=>typeof x==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(x);
const scope=x=>typeof x==='string'&&/^[A-Za-z0-9._:/-]{1,240}$/.test(x);
const pem=x=>typeof x==='string'&&x.length>0&&x.length<=16384;
const hash=x=>createHash('sha384').update(x).digest('hex');
const fingerprint=key=>hash(key.export({format:'der',type:'spki'}));
const own=(x,k)=>Object.hasOwn(x,k);
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
  Object.keys(x).length===fields.length&&fields.every(k=>own(x,k));
const compare=(a,b)=>a.keyId<b.keyId?-1:a.keyId>b.keyId?1:0;
const bounded=(x,n)=>Buffer.isBuffer(x)&&x.length>0&&x.length<=n;
const encode=x=>Buffer.from(JSON.stringify(x),'utf8');

function prepare({payload,checkpoint,policy},policyBound){
  const fields=['purpose','scopeId','requiredSigners',...(policyBound?['revision','revisionDigest']:[])];
  if(!bounded(payload,MAX_PAYLOAD)||!bounded(checkpoint,MAX_CHECKPOINT)||
     !exact(policy,fields)||
     (policyBound&&(!Number.isSafeInteger(policy.revision)||policy.revision<1||
       typeof policy.revisionDigest!=='string'||!/^[a-f0-9]{96}$/.test(policy.revisionDigest)))||
     !PURPOSES.has(policy.purpose)||!scope(policy.scopeId)||
     !Array.isArray(policy.requiredSigners)||policy.requiredSigners.length<1||
     policy.requiredSigners.length>MAX_SIGNERS)throw new TypeError('Invalid trusted evidence context');
  const required=policy.requiredSigners.map(item=>{
    if(!exact(item,['algorithm','keyId','publicKeyPem'])||!id(item.keyId)||!pem(item.publicKeyPem))
      throw new TypeError('Invalid trusted signer');
    const suite=getExperimentalSignatureSuite(item.algorithm);
    const key=suite.parsePublicKey(item.publicKeyPem);
    return {suite,key,algorithm:suite.id,keyId:item.keyId,keyFingerprint:fingerprint(key)};
  }).sort(compare);
  if(new Set(required.map(x=>x.keyId)).size!==required.length||
     new Set(required.map(x=>x.keyFingerprint)).size!==required.length)
    throw new TypeError('Duplicate trusted signer identity');
  // Hash exactly the supplied bytes synchronously; do not reserialize or
  // confuse a digest with an independently authenticated checkpoint.
  const body={
    schema:policyBound?POLICY_BOUND_SCHEMA:SCHEMA,purpose:policy.purpose,scopeId:policy.scopeId,
    ...(policyBound?{policyRevision:policy.revision,policyDigest:{algorithm:'SHA-384',value:policy.revisionDigest}}:{}),
    checkpoint:{algorithm:'SHA-384',length:checkpoint.length,value:hash(checkpoint)},
    payload:{algorithm:'SHA-384',length:payload.length,value:hash(payload)},
    requiredSigners:required.map(({algorithm,keyId,keyFingerprint})=>({algorithm,keyId,keyFingerprint})),
  };
  return {body,required,message:encode(body)};
}

/** Local proof-of-concept signer only. Production keys remain host-owned. */
function signEvidence({payload,checkpoint,policy,signers}={},policyBound){
  const {body,required,message}=prepare({payload,checkpoint,policy},policyBound);
  if(!Array.isArray(signers)||signers.length!==required.length||
     signers.some(x=>!exact(x,['keyId','privateKeyPem'])||!id(x.keyId)||!pem(x.privateKeyPem))||
     new Set(signers.map(x=>x.keyId)).size!==signers.length)
    throw new TypeError('Exact trusted signer set required');
  const signatures=required.map(({suite,keyId,algorithm,keyFingerprint})=>{
    const signer=signers.find(x=>x.keyId===keyId);
    if(!signer)throw new TypeError('Required signer missing');
    const key=suite.parsePrivateKey(signer.privateKeyPem);
    if(fingerprint(createPublicKey(key))!==keyFingerprint)throw new TypeError('Signer key mismatch');
    return {algorithm,keyId,value:suite.sign(message,key).toString('base64')};
  });
  const result=encode({...body,signatures});
  if(result.length>MAX_ENVELOPE)throw new TypeError('Evidence envelope too large');
  return result;
}

/** All signers required by the independent policy must verify. No fallback. */
function verifyEvidence({envelope,payload,checkpoint,policy}={},policyBound){
  try{
    if(!bounded(envelope,MAX_ENVELOPE))return false;
    const {body,required,message}=prepare({payload,checkpoint,policy},policyBound);
    const snapshot=Buffer.from(envelope);
    const parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(snapshot));
    if(!exact(parsed,[...Object.keys(body),'signatures'])||
       !Array.isArray(parsed.signatures)||parsed.signatures.length!==required.length)return false;
    const signatures=[];
    for(let i=0;i<required.length;i++){
      const expected=required[i],actual=parsed.signatures[i];
      if(!exact(actual,['algorithm','keyId','value'])||
         actual.algorithm!==expected.algorithm||actual.keyId!==expected.keyId||
         typeof actual.value!=='string'||
         actual.value.length!==4*Math.ceil(expected.suite.signatureBytes/3))return false;
      const bytes=Buffer.from(actual.value,'base64');
      if(bytes.length!==expected.suite.signatureBytes||bytes.toString('base64')!==actual.value)return false;
      signatures.push({algorithm:expected.algorithm,keyId:expected.keyId,value:actual.value});
    }
    // Rebuild every signed field from trusted inputs. Byte equality rejects
    // extra fields, duplicate JSON names, reordered or ambiguous encodings.
    if(!encode({...body,signatures}).equals(snapshot))return false;
    return required.every((r,i)=>r.suite.verify(message,r.key,Buffer.from(signatures[i].value,'base64')));
  }catch{return false;}
}


// Callers select an exact protocol, never the received envelope. The old
// private transcript is unchanged. The new profile authenticates the
// independently supplied policy revision digest; it does not authenticate
// the policy itself, establish freshness or resolve historical authority.
export function signExperimentalEvidence(input){
  return signEvidence(input,false);
}
export function verifyExperimentalEvidence(input){
  return verifyEvidence(input,false);
}
export function signPolicyBoundExperimentalEvidence(input){
  return signEvidence(input,true);
}
export function verifyPolicyBoundExperimentalEvidence(input){
  return verifyEvidence(input,true);
}
