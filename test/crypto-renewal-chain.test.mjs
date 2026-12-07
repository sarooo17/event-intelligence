import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,createPublicKey,generateKeyPairSync,sign} from 'node:crypto';
import {signExperimentalEvidence,signPolicyBoundExperimentalEvidence} from '../scripts/evidence/crypto-envelope-v2.mjs';
import {probeExperimentalMlDsa65} from '../scripts/evidence/crypto-experimental-suites.mjs';
import {verifyExperimentalRenewalChain,verifyPolicyBoundExperimentalRenewalChain} from '../scripts/evidence/crypto-renewal-chain.mjs';

const encode=x=>Buffer.from(JSON.stringify(x));
const digest=x=>createHash('sha384').update(x).digest('hex');
const key=(keyId,algorithm='Ed25519')=>{
  const {publicKey,privateKey}=generateKeyPairSync(algorithm==='ML-DSA-65'?'ml-dsa-65':'ed25519');
  return {keyId,algorithm,
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString(),
    privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
};
const entry=({keyId,algorithm,publicKeyPem},status)=>({keyId,algorithm,publicKeyPem,status});
function fixture({hybrid=false,policyBound=false}={}){
  const a=key('a'),b=key('b'),c=key('c'),authority=key('authority');
  const d=hybrid?key('d','ML-DSA-65'):null;
  const purpose='audit-archive',scopeId='tenant-a';
  const payload=Buffer.from('original immutable archive bytes'),checkpoint=Buffer.from('original checkpoint');
  const revision=(revision,sequence,previousDigest,keys)=>({schema:'ei.experimental.policy-revision.v1',
    purpose,scopeId,revision,sequence,previousDigest,keys});
  const first=revision(1,10,null,[entry(a,'active')]);
  const second=revision(2,30,digest(encode(first)),[entry(a,'retired'),entry(b,'active')]);
  const third=revision(3,50,digest(encode(second)),[entry(a,'retired'),entry(b,'revoked'),entry(c,'active'),...(d?[entry(d,'active')]:[])]);
  const history=[first,second,third];
  const authorityTrust={purpose,scopeId,keyId:authority.keyId,algorithm:authority.algorithm,
    publicKeyPem:authority.publicKeyPem,headDigest:digest(encode(third)),headRevision:3,asOfSequence:70};
  const anchor=(observationBytes,trust=authorityTrust,signer=authority)=>{
    const transcript={schema:'ei.experimental.history-authority-anchor.v1',purpose,scopeId,
      authorityKeyId:signer.keyId,authorityAlgorithm:signer.algorithm,
      authorityFingerprint:digest(createPublicKey(signer.publicKeyPem).export({format:'der',type:'spki'})),
      headDigest:trust.headDigest,headRevision:trust.headRevision,asOfSequence:trust.asOfSequence,
      observationDigest:digest(observationBytes)};
    return encode({...transcript,signature:sign(null,encode(transcript),signer.privateKeyPem).toString('base64')});
  };
  const makeRecord=(content,signer,policyRow,sequence,{bound=policyBound,signedRow=policyRow}={})=>{
    const signers=Array.isArray(signer)?signer:[signer];
    const policy={purpose,scopeId,requiredSigners:signers.map(s=>entry(s,'active')).map(({status,...k})=>k)};
    const signEvidence=bound?signPolicyBoundExperimentalEvidence:signExperimentalEvidence;
    const envelope=signEvidence({payload:content,checkpoint,policy:bound?{...policy,
      revision:signedRow.revision,revisionDigest:digest(encode(signedRow))}:policy,
      signers:signers.map(({keyId,privateKeyPem})=>({keyId,privateKeyPem}))});
    const observationBytes=encode({schema:'ei.experimental.evidence-observation.v1',purpose,scopeId,
      policyRevision:policyRow.revision,policyDigest:digest(encode(policyRow)),sequence,
      envelopeDigest:digest(envelope),checkpointDigest:digest(checkpoint)});
    return {envelope,observationBytes,anchorBytes:anchor(observationBytes)};
  };
  const origin=makeRecord(payload,a,first,20);
  // Independently construct the documented link transcript; production
  // verifier supplies no builder or digest helper to this test oracle.
  const link=(ordinal,previous,extra={})=>encode({schema:'ei.experimental.evidence-renewal.v1',
    purpose,scopeId,ordinal,originalPayloadDigest:digest(payload),originalCheckpointDigest:digest(checkpoint),
    originalEnvelopeDigest:digest(origin.envelope),originalObservationDigest:digest(origin.observationBytes),
    predecessorEnvelopeDigest:digest(previous.envelope),predecessorObservationDigest:digest(previous.observationBytes),...extra});
  const renewal1=makeRecord(link(1,origin),b,second,40);
  const renewal2=makeRecord(link(2,renewal1),d?[c,d]:c,third,60);
  const pins=records=>({anchorDigests:records.map(x=>digest(x.anchorBytes)),
    headEnvelopeDigest:digest(records.at(-1).envelope)});
  const inputs={historyBytes:encode(history),authorityTrust,chainTrust:pins([origin,renewal1,renewal2]),
    origin,renewals:[renewal1,renewal2],payload,checkpoint};
  const verify=extra=>(policyBound?verifyPolicyBoundExperimentalRenewalChain:verifyExperimentalRenewalChain)({...inputs,...extra});
  return {a,b,c,authority,history,first,second,third,revision,anchor,makeRecord,origin,renewal1,renewal2,link,pins,inputs,verify};
}

test('two renewals across retired and revoked keys preserve exact original evidence and historical-only result',()=>{
  const f=fixture(),before=[f.inputs.payload,f.inputs.checkpoint,f.origin.envelope,
    f.renewal1.envelope,f.renewal2.envelope].map(digest);
  assert.deepEqual(f.verify({}),{verified:true,historicalOnly:true,authorizedToSignOrReplay:false,
    renewals:2,headEnvelopeDigest:f.inputs.chainTrust.headEnvelopeDigest});
  assert.deepEqual([f.inputs.payload,f.inputs.checkpoint,f.origin.envelope,f.renewal1.envelope,f.renewal2.envelope].map(digest),before);
  assert.equal(f.verify({payload:Buffer.from('other archive')}).verified,false);
  assert.equal(f.verify({checkpoint:Buffer.from('other checkpoint')}).verified,false);
});

test('reject omitted, reordered, replayed and forked records against pinned chain',()=>{
  const f=fixture();
  for(const renewals of [[],[f.renewal1],[f.renewal2],[f.renewal2,f.renewal1],[f.renewal1,f.renewal1]]){
    assert.equal(f.verify({renewals}).verified,false);
  }
  assert.equal(f.verify({chainTrust:{...f.inputs.chainTrust,headEnvelopeDigest:'0'.repeat(96)}}).verified,false);
  const fork=f.makeRecord(f.link(2,f.renewal1),f.c,f.third,61);
  assert.equal(f.verify({renewals:[f.renewal1,fork]}).verified,false);
  assert.equal(f.verify({chainTrust:f.pins([f.origin,f.renewal1])}).verified,false);
});

test('even valid signatures and authority pins cannot authorize wrong predecessor, ordinal or sequence',()=>{
  const f=fixture();
  const candidates=[
    f.makeRecord(f.link(2,f.origin),f.c,f.third,60),
    f.makeRecord(f.link(3,f.renewal1),f.c,f.third,60),
    f.makeRecord(f.link(2,f.renewal1,{originalPayloadDigest:'0'.repeat(96)}),f.c,f.third,60),
    f.makeRecord(f.link(2,f.renewal1),f.b,f.second,40),
  ];
  for(const candidate of candidates)assert.equal(f.verify({
    renewals:[f.renewal1,candidate],chainTrust:f.pins([f.origin,f.renewal1,candidate]),
  }).verified,false);
});

test('current compromise cannot be laundered by old valid anchors or subsequent good signatures',()=>{
  const f=fixture();
  const compromised=f.revision(4,75,digest(encode(f.third)),
    [entry(f.a,'compromised'),entry(f.b,'revoked'),entry(f.c,'active')]);
  const trust={...f.inputs.authorityTrust,headRevision:4,headDigest:digest(encode(compromised)),asOfSequence:80};
  const historyBytes=encode([...f.history,compromised]);
  assert.equal(f.verify({authorityTrust:trust,historyBytes}).verified,false);
  const [origin,renewal1,renewal2]=[f.origin,f.renewal1,f.renewal2].map(record=>({
    ...record,anchorBytes:f.anchor(record.observationBytes,trust),
  }));
  assert.equal(f.verify({authorityTrust:trust,historyBytes,origin,renewals:[renewal1,renewal2],
    chainTrust:f.pins([origin,renewal1,renewal2])}).verified,false);
});

test('all anchors must match the one pinned authority frontier and distinct root',()=>{
  const f=fixture(),older={...f.inputs.authorityTrust,asOfSequence:69};
  const mixed={...f.origin,anchorBytes:f.anchor(f.origin.observationBytes,older)};
  assert.equal(f.verify({origin:mixed,chainTrust:f.pins([mixed,f.renewal1,f.renewal2])}).verified,false);
  assert.equal(f.verify({authorityTrust:{...f.inputs.authorityTrust,scopeId:'tenant-b'}}).verified,false);
  assert.equal(f.verify({authorityTrust:{...f.inputs.authorityTrust,publicKeyPem:f.a.publicKeyPem}}).verified,false);
  const altered={...f.renewal2,observationBytes:encode({...JSON.parse(f.renewal2.observationBytes),sequence:61})};
  assert.equal(f.verify({renewals:[f.renewal1,altered]}).verified,false);
});

test('native renewal from Ed25519 to an all-required Ed25519 + ML-DSA-65 policy',()=>{
  if(!probeExperimentalMlDsa65()){
    if(process.env.EI_REQUIRE_ML_DSA65==='1')assert.fail('Mandatory native ML-DSA-65 capability unavailable');
    return;
  }
  const f=fixture({hybrid:true});
  assert.equal(f.verify({}).verified,true);
  const parsed=JSON.parse(f.renewal2.envelope);
  assert.equal(parsed.signatures.length,2);
  // A fresh authority pin is not a substitute for the missing PQ signature.
  const envelope=encode({...parsed,signatures:parsed.signatures.filter(s=>s.algorithm!=='ML-DSA-65')});
  const observationBytes=encode({...JSON.parse(f.renewal2.observationBytes),envelopeDigest:digest(envelope)});
  const stripped={envelope,observationBytes,anchorBytes:f.anchor(observationBytes)};
  assert.equal(f.verify({renewals:[f.renewal1,stripped],chainTrust:f.pins([f.origin,f.renewal1,stripped])}).verified,false);
});


test('policy-bound renewal selects one profile for the entire chain and refuses mixed or relabelled records',()=>{
  const f=fixture({policyBound:true});
  assert.equal(f.verify({}).verified,true);
  assert.equal(verifyExperimentalRenewalChain(f.inputs).verified,false);
  const old=fixture();
  assert.equal(verifyPolicyBoundExperimentalRenewalChain(old.inputs).verified,false);
  for(const candidate of [
    f.makeRecord(f.link(2,f.renewal1),f.c,f.third,60,{bound:false}),
    f.makeRecord(f.link(2,f.renewal1),f.c,f.third,60,{signedRow:f.second}),
  ])assert.equal(f.verify({renewals:[f.renewal1,candidate],
    chainTrust:f.pins([f.origin,f.renewal1,candidate])}).verified,false);
  const compromised=f.revision(4,75,digest(encode(f.third)),
    [entry(f.a,'compromised'),entry(f.b,'revoked'),entry(f.c,'active')]);
  const trust={...f.inputs.authorityTrust,headRevision:4,headDigest:digest(encode(compromised)),asOfSequence:80};
  const records=[f.origin,f.renewal1,f.renewal2].map(record=>({...record,
    anchorBytes:f.anchor(record.observationBytes,trust)}));
  assert.equal(f.verify({authorityTrust:trust,historyBytes:encode([...f.history,compromised]),
    origin:records[0],renewals:records.slice(1),chainTrust:f.pins(records)}).verified,false);
});
test('policy-bound lifecycle native hybrid renewal requires both signatures after independent re-anchoring',()=>{
  if(!probeExperimentalMlDsa65()){
    if(process.env.EI_REQUIRE_ML_DSA65==='1')assert.fail('Mandatory native ML-DSA-65 capability unavailable');
    return;
  }
  const f=fixture({hybrid:true,policyBound:true});
  assert.equal(f.verify({}).verified,true);
  const parsed=JSON.parse(f.renewal2.envelope);
  assert.equal(parsed.signatures.length,2);
  const envelope=encode({...parsed,signatures:parsed.signatures.filter(s=>s.algorithm!=='ML-DSA-65')});
  const observationBytes=encode({...JSON.parse(f.renewal2.observationBytes),envelopeDigest:digest(envelope)});
  const stripped={envelope,observationBytes,anchorBytes:f.anchor(observationBytes)};
  assert.equal(f.verify({renewals:[f.renewal1,stripped],chainTrust:f.pins([f.origin,f.renewal1,stripped])}).verified,false);
});
