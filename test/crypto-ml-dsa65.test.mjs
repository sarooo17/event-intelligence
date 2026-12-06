import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {getExperimentalSignatureSuite,probeExperimentalMlDsa65} from '../scripts/evidence/crypto-experimental-suites.mjs';
import {getSignatureSuite} from '../scripts/lib/crypto-signature-suites.mjs';
import {signExperimentalEvidence,verifyExperimentalEvidence} from '../scripts/evidence/crypto-envelope-v2.mjs';

const native=probeExperimentalMlDsa65();
const required=process.env.EI_REQUIRE_ML_DSA65==='1';
const key=type=>{
  const {privateKey,publicKey}=generateKeyPairSync(type);
  return {privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString(),
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString()};
};

test('capability is explicitly reported and required CI cannot silently skip PQ',()=>{
  console.log('ML-DSA-65 native capability:',native,'Node:',process.version,'OpenSSL:',process.versions.openssl);
  if(required)assert.equal(native,true,'native ML-DSA-65 mandatory for this lane');
  assert.throws(()=>getSignatureSuite('ML-DSA-65'),/Unsupported/);
  assert.throws(()=>getExperimentalSignatureSuite('ML-DSA-44'),/Unsupported/);
  const old=key('ed25519'),suite=getExperimentalSignatureSuite('ML-DSA-65');
  assert.throws(()=>suite.parsePublicKey(old.publicKeyPem));
  assert.throws(()=>suite.parsePrivateKey(old.privateKeyPem));
  const inputs={payload:Buffer.from('archive'),checkpoint:Buffer.from('checkpoint'),
    policy:{purpose:'audit-archive',scopeId:'tenant-a',requiredSigners:[
      {algorithm:'ML-DSA-65',keyId:'pq',publicKeyPem:old.publicKeyPem},
    ]}};
  assert.throws(()=>signExperimentalEvidence({...inputs,signers:[{keyId:'pq',privateKeyPem:old.privateKeyPem}]}));
  assert.equal(verifyExperimentalEvidence({...inputs,envelope:Buffer.from('{}')}),false);
});

test('native pure ML-DSA-65 imports PEM, signs and verifies exact bytes', {skip:!native},()=>{
  const keys=key('ml-dsa-65'),suite=getExperimentalSignatureSuite('ML-DSA-65');
  const priv=suite.parsePrivateKey(keys.privateKeyPem),pub=suite.parsePublicKey(keys.publicKeyPem);
  const message=Buffer.from('exact transcript');
  const sig=suite.sign(message,priv);
  assert.equal(sig.length,3309);
  assert.equal(verify(null,message,keys.publicKeyPem,sig),true);
  assert.equal(suite.verify(message,pub,sign(null,message,keys.privateKeyPem)),true);
  assert.equal(suite.verify(Buffer.from('other'),pub,sig),false);
  assert.equal(suite.verify(message,pub,sig.subarray(0,3308)),false);
  assert.equal(suite.verify(message,suite.parsePublicKey(key('ml-dsa-65').publicKeyPem),sig),false);
});

test('both Ed25519 and ML-DSA-65 signatures are mandatory under hybrid policy',{skip:!native},()=>{
  const classical=key('ed25519'),pq=key('ml-dsa-65');
  const policy={purpose:'mcp-occurrence-archive',scopeId:'tenant-a',requiredSigners:[
    {algorithm:'Ed25519',keyId:'classical',publicKeyPem:classical.publicKeyPem},
    {algorithm:'ML-DSA-65',keyId:'pq',publicKeyPem:pq.publicKeyPem},
  ]};
  const inputs={payload:Buffer.from('archive bytes'),checkpoint:Buffer.from('pinned checkpoint'),policy};
  const signers=[{keyId:'classical',privateKeyPem:classical.privateKeyPem},{keyId:'pq',privateKeyPem:pq.privateKeyPem}];
  const envelope=signExperimentalEvidence({...inputs,signers});
  assert.equal(verifyExperimentalEvidence({...inputs,envelope}),true);
  const parsed=JSON.parse(envelope),{signatures,...body}=parsed;
  assert.equal(Buffer.from(signatures[1].value,'base64').length,3309);
  assert.equal(verify(null,Buffer.from(JSON.stringify(body)),pq.publicKeyPem,Buffer.from(signatures[1].value,'base64')),true);
  for(const index of [0,1]){
    const missing=JSON.parse(envelope);missing.signatures.splice(index,1);
    assert.equal(verifyExperimentalEvidence({...inputs,envelope:Buffer.from(JSON.stringify(missing))}),false);
    const altered=JSON.parse(envelope),sig=Buffer.from(altered.signatures[index].value,'base64');
    sig[0]^=1;altered.signatures[index].value=sig.toString('base64');
    assert.equal(verifyExperimentalEvidence({...inputs,envelope:Buffer.from(JSON.stringify(altered))}),false);
  }
  const downgrade=JSON.parse(envelope);
  downgrade.requiredSigners.pop();downgrade.signatures.pop();
  assert.equal(verifyExperimentalEvidence({...inputs,envelope:Buffer.from(JSON.stringify(downgrade))}),false);
  const oldPolicy={...policy,requiredSigners:policy.requiredSigners.slice(0,1)};
  const classicalOnly=signExperimentalEvidence({...inputs,policy:oldPolicy,signers:signers.slice(0,1)});
  assert.equal(verifyExperimentalEvidence({...inputs,envelope:classicalOnly}),false);
  assert.throws(()=>signExperimentalEvidence({...inputs,signers:signers.slice(0,1)}));
  assert.equal(verifyExperimentalEvidence({...inputs,envelope,policy:{...policy,requiredSigners:[
    policy.requiredSigners[0],{...policy.requiredSigners[1],publicKeyPem:key('ml-dsa-65').publicKeyPem},
  ]}}),false);
});
