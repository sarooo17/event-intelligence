import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,createPublicKey,generateKeyPairSync,sign} from 'node:crypto';
import {signExperimentalEvidence,signPolicyBoundExperimentalEvidence} from '../scripts/evidence/crypto-envelope-v2.mjs';
import {verifyPinnedHistoricalEvidence,verifyAuthorityAnchoredHistoricalEvidence,verifyPolicyBoundPinnedHistoricalEvidence,verifyPolicyBoundAuthorityAnchoredHistoricalEvidence} from '../scripts/evidence/crypto-pinned-history.mjs';

const encode=x=>Buffer.from(JSON.stringify(x));
const hash=x=>createHash('sha384').update(x).digest('hex');
function key(keyId){
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  return {keyId,algorithm:'Ed25519',
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString(),
    privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
}
const entry=({keyId,algorithm,publicKeyPem},status='active')=>({keyId,algorithm,publicKeyPem,status});
function fixture(){
  const old=key('a'),next=key('b'),purpose='audit-archive',scopeId='tenant-a';
  const revision=(revision,sequence,previousDigest,keys)=>({schema:'ei.experimental.policy-revision.v1',
    purpose,scopeId,revision,sequence,previousDigest,keys});
  const first=revision(1,10,null,[entry(old)]);
  const second=revision(2,30,hash(encode(first)),[entry(old,'retired'),entry(next)]);
  const payload=Buffer.from('original archived evidence'),checkpoint=Buffer.from('independently pinned checkpoint');
  const policy={purpose,scopeId,requiredSigners:[{keyId:old.keyId,algorithm:old.algorithm,publicKeyPem:old.publicKeyPem}]};
  const envelope=signExperimentalEvidence({payload,checkpoint,policy,
    signers:[{keyId:old.keyId,privateKeyPem:old.privateKeyPem}]});
  const observation={schema:'ei.experimental.evidence-observation.v1',purpose,scopeId,
    policyRevision:1,policyDigest:hash(encode(first)),sequence:20,
    envelopeDigest:hash(envelope),checkpointDigest:hash(checkpoint)};
  const history=(rows,asOfSequence=rows.at(-1).sequence)=>({historyBytes:encode(rows),trust:{purpose,scopeId,headDigest:hash(encode(rows.at(-1))),headRevision:rows.length,asOfSequence}});
  const observed=o=>({observationBytes:encode(o),observationDigest:hash(encode(o))});
  const inputs={...history([first,second]),...observed(observation),envelope,payload,checkpoint};
  const verify=extra=>verifyPinnedHistoricalEvidence({...inputs,...extra});
  return {old,next,first,second,observation,history,observed,inputs,verify,revision};
}

test('retired signer verifies historical exact bytes under separately pinned ordered observation only',()=>{
  const f=fixture();
  assert.deepEqual(f.verify({}),{verified:true,historicalOnly:true,authorizedToSignOrReplay:false,policyRevision:1});
  assert.equal(f.verify(f.observed({...f.observation,sequence:30})).verified,false);
  assert.equal(f.verify({observationDigest:'0'.repeat(96)}).verified,false);
  assert.equal(f.verify({payload:Buffer.from('altered payload')}).verified,false);
  assert.equal(f.verify({checkpoint:Buffer.from('other checkpoint')}).verified,false);
  assert.equal(f.verify({envelope:Buffer.concat([f.inputs.envelope,Buffer.from(' ')])}).verified,false);
});

test('reject stale history, wrong scope, predecessor forks and noncanonical history or observation',()=>{
  const f=fixture();
  assert.equal(f.verify({historyBytes:encode([f.first])}).verified,false);
  assert.equal(f.verify({...f.history([f.first]),...f.observed({...f.observation,sequence:20})}).verified,false);
  assert.equal(f.verify({trust:{...f.inputs.trust,scopeId:'tenant-b'}}).verified,false);
  assert.equal(f.verify(f.history([f.first,{...f.second,previousDigest:'0'.repeat(96)}])).verified,false);
  assert.equal(f.verify({historyBytes:Buffer.concat([f.inputs.historyBytes,Buffer.from('\n')])}).verified,false);
  const bytes=Buffer.from(f.inputs.observationBytes.toString().replace('"sequence":20','"sequence":19,"sequence":20'));
  assert.equal(f.verify({observationBytes:bytes,observationDigest:hash(bytes)}).verified,false);
});

test('never reassign key IDs, erase retired keys, reactivate them, or accept known compromise',()=>{
  const f=fixture(),replacement=key('a');
  const cases=[
    [f.first,{...f.second,keys:[entry(replacement,'retired'),entry(f.next)]}],
    [f.first,{...f.second,keys:[entry(f.next)]}],
    [f.first,{...f.second,keys:[entry(f.old,'compromised'),entry(f.next)]}],
    [f.first,{...f.second,keys:[entry(f.old,'retired'),entry({...f.old,keyId:'b'})]}],
    [f.first,f.second,f.revision(3,40,hash(encode(f.second)),[entry(f.old),entry(f.next)])],
  ];
  for(const rows of cases)assert.equal(f.verify(f.history(rows)).verified,false);
});

test('revocation permits only prior independently observed history; compromise overrides it',()=>{
  const f=fixture();
  const revoked={...f.second,keys:[entry(f.old,'revoked'),entry(f.next)]};
  assert.equal(f.verify(f.history([f.first,revoked])).verified,true);
  assert.equal(f.verify({...f.history([f.first,revoked]),...f.observed({...f.observation,sequence:31})}).verified,false);
  const compromised=f.revision(3,40,hash(encode(revoked)),[entry(f.old,'compromised'),entry(f.next)]);
  assert.equal(f.verify(f.history([f.first,revoked,compromised])).verified,false);
});

test('current-policy observations after rotation require a separately pinned authority high-water mark',()=>{
  const f=fixture(),policy={purpose:'audit-archive',scopeId:'tenant-a',
    requiredSigners:[{keyId:f.next.keyId,algorithm:f.next.algorithm,publicKeyPem:f.next.publicKeyPem}]};
  const envelope=signExperimentalEvidence({payload:f.inputs.payload,checkpoint:f.inputs.checkpoint,policy,
    signers:[{keyId:f.next.keyId,privateKeyPem:f.next.privateKeyPem}]});
  const observation={...f.observation,policyRevision:2,policyDigest:hash(encode(f.second)),
    sequence:35,envelopeDigest:hash(envelope)};
  const observed=f.observed(observation);
  const inputs={...observed,envelope};
  assert.equal(f.verify(inputs).verified,false);
  assert.equal(f.verify({...inputs,...f.history([f.first,f.second],35)}).verified,true);
  assert.equal(f.verify({...inputs,...f.history([f.first,f.second],34)}).verified,false);
  assert.equal(f.verify({...inputs,...f.history([f.first,f.second],29)}).verified,false);
  assert.equal(f.verify({...inputs,trust:{...f.inputs.trust,asOfSequence:undefined}}).verified,false);
  // A fresh independently authenticated head showing compromise wins.
  const suspended=f.revision(3,40,hash(encode(f.second)),[entry(f.old,'retired'),entry(f.next,'compromised')]);
  assert.equal(f.verify({...inputs,...f.history([f.first,f.second,suspended],50)}).verified,false);
});

test('emergency suspension may retain historical verification without authorizing any active signer',()=>{
  const f=fixture();
  const suspended=f.revision(3,40,hash(encode(f.second)),[entry(f.old,'retired'),entry(f.next,'revoked')]);
  assert.equal(f.verify(f.history([f.first,f.second,suspended],45)).verified,true);
  const observed=f.observed({...f.observation,policyRevision:3,policyDigest:hash(encode(suspended)),sequence:42});
  assert.equal(f.verify({...f.history([f.first,f.second,suspended],45),...observed}).verified,false);
});


function signedAnchor(f,authority,overrides={}){
  const transcript={schema:'ei.experimental.history-authority-anchor.v1',
    purpose:f.inputs.trust.purpose,scopeId:f.inputs.trust.scopeId,
    authorityKeyId:authority.keyId,authorityAlgorithm:authority.algorithm,
    authorityFingerprint:hash(createPublicKey(authority.publicKeyPem).export({format:'der',type:'spki'})),
    headDigest:f.inputs.trust.headDigest,headRevision:f.inputs.trust.headRevision,
    asOfSequence:f.inputs.trust.asOfSequence,observationDigest:f.inputs.observationDigest,...overrides};
  const signature=sign(null,encode(transcript),authority.privateKeyPem).toString('base64');
  const anchorBytes=encode({...transcript,signature});
  const authorityPolicy={purpose:f.inputs.trust.purpose,scopeId:f.inputs.trust.scopeId,
    keyId:authority.keyId,algorithm:authority.algorithm,publicKeyPem:authority.publicKeyPem,
    expectedAnchorDigest:hash(anchorBytes),minimumSequence:30};
  return {anchorBytes,authorityPolicy};
}
test('separately signed authority binds exact history and observation to independently pinned head',()=>{
  const f=fixture(),authority=key('independent-authority');
  const a=signedAnchor(f,authority);
  const verify=extra=>verifyAuthorityAnchoredHistoricalEvidence({...f.inputs,...a,...extra});
  assert.deepEqual(verify({}),{verified:true,historicalOnly:true,authorizedToSignOrReplay:false,policyRevision:1});
  assert.equal(verify({authorityPolicy:{...a.authorityPolicy,expectedAnchorDigest:'0'.repeat(96)}}).verified,false);
  assert.equal(verify({authorityPolicy:{...a.authorityPolicy,minimumSequence:31}}).verified,false);
  assert.equal(verify({authorityPolicy:{...a.authorityPolicy,publicKeyPem:key('other').publicKeyPem}}).verified,false);
  assert.equal(verify({authorityPolicy:{...a.authorityPolicy,scopeId:'tenant-b'}}).verified,false);
  assert.equal(verify({authorityPolicy:{...a.authorityPolicy,algorithm:'unknown-suite'}}).verified,false);
  assert.equal(verify({observationBytes:encode({...f.observation,sequence:21})}).verified,false);
  assert.equal(verify({historyBytes:encode([f.first])}).verified,false);
  // Even if a caller accidentally pins tampered bytes, their authority
  // signature must still verify; changing a field cannot be authenticated.
  const altered=encode({...JSON.parse(a.anchorBytes),asOfSequence:31});
  assert.equal(verify({anchorBytes:altered,authorityPolicy:{...a.authorityPolicy,expectedAnchorDigest:hash(altered)}}).verified,false);
  const whitespace=Buffer.concat([a.anchorBytes,Buffer.from(' ')]);
  assert.equal(verify({anchorBytes:whitespace,authorityPolicy:{...a.authorityPolicy,expectedAnchorDigest:hash(whitespace)}}).verified,false);
});
test('archive signer cannot act as its own historical authority, even under a different key ID',()=>{
  const f=fixture();
  const a=signedAnchor(f,{...f.old,keyId:'pretend-independent'});
  assert.equal(verifyAuthorityAnchoredHistoricalEvidence({...f.inputs,...a}).verified,false);
  const b=signedAnchor(f,{...f.next,keyId:'pretend-independent'});
  assert.equal(verifyAuthorityAnchoredHistoricalEvidence({...f.inputs,...b}).verified,false);
});


test('policy-bound history derives exact revision from authenticated history, never from envelope or caller override',()=>{
  const f=fixture(),authority=key('independent-authority');
  // A second legitimate policy revision deliberately retains the same key.
  const second=f.revision(2,30,hash(encode(f.first)),[entry(f.old)]);
  const history=f.history([f.first,second],50);
  const policy={purpose:f.first.purpose,scopeId:f.first.scopeId,
    requiredSigners:[{keyId:f.old.keyId,algorithm:f.old.algorithm,publicKeyPem:f.old.publicKeyPem}],
    revision:1,revisionDigest:hash(encode(f.first))};
  const signers=[{keyId:f.old.keyId,privateKeyPem:f.old.privateKeyPem}];
  const {payload,checkpoint}=f.inputs;
  const envelope=signPolicyBoundExperimentalEvidence({payload,checkpoint,policy,signers});
  const firstObservation={...f.observation,envelopeDigest:hash(envelope)};
  const original={...history,...f.observed(firstObservation),payload,checkpoint,envelope};
  assert.equal(verifyPolicyBoundPinnedHistoricalEvidence(original).verified,true);
  assert.equal(verifyPinnedHistoricalEvidence(original).verified,false);
  const anchor=signedAnchor({inputs:original},authority);
  assert.equal(verifyPolicyBoundAuthorityAnchoredHistoricalEvidence({...original,...anchor}).verified,true);
  assert.equal(verifyAuthorityAnchoredHistoricalEvidence({...original,...anchor}).verified,false);
  // Authority independently signs a new observation, with the same exact
  // evidence bytes. Its valid signature does not rebind the archive signer.
  const relabelled={...original,...f.observed({...firstObservation,policyRevision:2,
    policyDigest:hash(encode(second)),sequence:40})};
  const relabelledAnchor=signedAnchor({inputs:relabelled},authority);
  assert.equal(verifyPolicyBoundPinnedHistoricalEvidence(relabelled).verified,false);
  assert.equal(verifyPolicyBoundAuthorityAnchoredHistoricalEvidence({...relabelled,...relabelledAnchor}).verified,false);
  const correctEnvelope=signPolicyBoundExperimentalEvidence({payload,checkpoint,
    policy:{...policy,revision:2,revisionDigest:hash(encode(second))},signers});
  const current={...relabelled,envelope:correctEnvelope,...f.observed({...firstObservation,
    policyRevision:2,policyDigest:hash(encode(second)),sequence:40,envelopeDigest:hash(correctEnvelope)})};
  assert.equal(verifyPolicyBoundAuthorityAnchoredHistoricalEvidence({...current,
    ...signedAnchor({inputs:current},authority)}).verified,true);
  const legacy={...history,...f.observed(f.observation),payload,checkpoint,envelope:f.inputs.envelope};
  assert.equal(verifyPinnedHistoricalEvidence(legacy).verified,true);
  assert.equal(verifyPolicyBoundPinnedHistoricalEvidence(legacy).verified,false);
});
