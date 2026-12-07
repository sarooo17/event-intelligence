import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify} from 'node:crypto';
import {signExperimentalEvidence,verifyExperimentalEvidence,
  signPolicyBoundExperimentalEvidence,verifyPolicyBoundExperimentalEvidence} from
  '../scripts/evidence/crypto-envelope-v2.mjs';
import {probeExperimentalMlDsa65} from '../scripts/evidence/crypto-experimental-suites.mjs';
const hash=x=>createHash('sha384').update(x).digest('hex');
const bytes=x=>Buffer.from(JSON.stringify(x));
function fixture(hybrid=false){
  const pair=(keyId,algorithm)=>({keyId,algorithm,
    ...generateKeyPairSync(algorithm==='ML-DSA-65'?'ml-dsa-65':'ed25519')});
  const keys=[pair('a','Ed25519'),pair('b',hybrid?'ML-DSA-65':'Ed25519')];
  const requiredSigners=keys.map(({keyId,algorithm,publicKey})=>({keyId,algorithm,
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString()}));
  const signers=keys.map(({keyId,privateKey})=>({keyId,
    privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString()}));
  const payload=Buffer.from('original archive'),checkpoint=Buffer.from('independently pinned checkpoint');
  const policy={purpose:'audit-archive',scopeId:'tenant-a',revision:7,
    revisionDigest:hash(Buffer.from('independent exact policy revision seven')),requiredSigners};
  const input={payload,checkpoint,policy};
  const envelope=signPolicyBoundExperimentalEvidence({...input,signers});
  // Independent transcript construction: no EI canonicalization helper
  // or envelope-derived signed field is used by this test oracle.
  const body={
    schema:'ei.crypto-evidence.policy-bound.v1',purpose:'audit-archive',scopeId:'tenant-a',
    policyRevision:7,policyDigest:{algorithm:'SHA-384',value:policy.revisionDigest},
    checkpoint:{algorithm:'SHA-384',length:checkpoint.length,value:hash(checkpoint)},
    payload:{algorithm:'SHA-384',length:payload.length,value:hash(payload)},
    requiredSigners:keys.map(({keyId,algorithm,publicKey})=>({algorithm,keyId,
      keyFingerprint:hash(publicKey.export({format:'der',type:'spki'}))})),
  };
  const nativeEnvelope=bytes({...body,signatures:keys.map(({algorithm,keyId,privateKey})=>({
    algorithm,keyId,value:sign(null,bytes(body),privateKey).toString('base64'),
  }))});
  return {keys,input,signers,envelope,body,nativeEnvelope};
}
function crossCheck(f){
  assert.equal(verifyPolicyBoundExperimentalEvidence({...f.input,envelope:f.nativeEnvelope}),true);
  assert.equal(verifyPolicyBoundExperimentalEvidence({...f.input,envelope:f.envelope}),true);
  const {signatures,...body}=JSON.parse(f.envelope);
  assert.deepEqual(bytes(body),bytes(f.body));
  for(let i=0;i<f.keys.length;i++)assert.equal(verify(null,bytes(f.body),f.keys[i].publicKey,
    Buffer.from(signatures[i].value,'base64')),true);
}
test('revision-bound transcript verifies in both directions against independently assembled native signatures',()=>{
  const f=fixture();crossCheck(f);
  assert.deepEqual(f.envelope,f.nativeEnvelope); // deterministic Ed25519
  const verifyInput=extra=>verifyPolicyBoundExperimentalEvidence({...f.input,envelope:f.envelope,...extra});
  // The signer set is unchanged, so only the signed revision/digest makes
  // this replay invalid. The independent host chooses the actual policy.
  for(const policy of [
    {...f.input.policy,revision:8},
    {...f.input.policy,revisionDigest:'0'.repeat(96)},
    {...f.input.policy,revision:0},
    {...f.input.policy,revision:Number.MAX_SAFE_INTEGER+1},
    {...f.input.policy,revisionDigest:'A'.repeat(96)},
    {...f.input.policy,scopeId:'tenant-b'},
    {...f.input.policy,purpose:'mcp-occurrence-archive'},
  ])assert.equal(verifyInput({policy}),false);
  for(const changed of [
    {...JSON.parse(f.envelope),policyRevision:8},
    {...JSON.parse(f.envelope),policyDigest:{algorithm:'SHA-256',value:f.input.policy.revisionDigest}},
    {...JSON.parse(f.envelope),untrustedApproval:true},
  ])assert.equal(verifyInput({envelope:bytes(changed)}),false);
  assert.equal(verifyInput({envelope:Buffer.from(f.envelope.toString().replace('"policyRevision":7','"policyRevision":8,"policyRevision":7'))}),false);
  const {revision,revisionDigest,...legacyPolicy}=f.input.policy;
  const legacy={...f.input,policy:legacyPolicy};
  const old=signExperimentalEvidence({...legacy,signers:f.signers});
  assert.equal(verifyExperimentalEvidence({...legacy,envelope:old}),true);
  assert.equal(verifyExperimentalEvidence({...legacy,envelope:f.envelope}),false);
  assert.equal(verifyPolicyBoundExperimentalEvidence({...f.input,envelope:old}),false);
  assert.equal(verifyPolicyBoundExperimentalEvidence({...legacy,envelope:f.envelope}),false);
  assert.throws(()=>signPolicyBoundExperimentalEvidence({...legacy,signers:f.signers}));
  assert.throws(()=>signExperimentalEvidence({...f.input,signers:f.signers}));
});
test('native hybrid revision-bound profile refuses stripping and stale policy even with identical keys',()=>{
  if(!probeExperimentalMlDsa65()){
    if(process.env.EI_REQUIRE_ML_DSA65==='1')assert.fail('Mandatory ML-DSA-65 unavailable');
    return;
  }
  const f=fixture(true);crossCheck(f);
  const stripped=JSON.parse(f.envelope);stripped.signatures.pop();
  assert.equal(verifyPolicyBoundExperimentalEvidence({...f.input,envelope:bytes(stripped)}),false);
  const stale={...f.input.policy,revision:6,revisionDigest:hash(Buffer.from('older policy'))};
  assert.equal(verifyPolicyBoundExperimentalEvidence({...f.input,policy:stale,envelope:f.envelope}),false);
});
