// Explicit CI-only cross-provider experiment; no runtime or npm dependency.
import assert from 'node:assert/strict';
import {generateKeyPairSync,createPublicKey} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {signExperimentalEvidence,verifyExperimentalEvidence} from '../../scripts/evidence/crypto-envelope-v2.mjs';
import {getExperimentalSignatureSuite,probeExperimentalMlDsa65} from '../../scripts/evidence/crypto-experimental-suites.mjs';

const oracle=process.argv[2];
assert.ok(oracle,'CIRCL executable required');
assert.equal(probeExperimentalMlDsa65(),true,'native ML-DSA-65 mandatory');
const {privateKey,publicKey}=generateKeyPairSync('ml-dsa-65');
const publicKeyPem=publicKey.export({format:'pem',type:'spki'}).toString();
const privateKeyPem=privateKey.export({format:'pem',type:'pkcs8'}).toString();
const policy={purpose:'audit-archive',scopeId:'test-scope',requiredSigners:[
  {algorithm:'ML-DSA-65',keyId:'native',publicKeyPem},
]};
const payload=Buffer.from('isolated EI cross-provider fixture');
const checkpoint=Buffer.from('test-only checkpoint');
const envelope=signExperimentalEvidence({payload,checkpoint,policy,signers:[
  {keyId:'native',privateKeyPem},
]});
assert.equal(verifyExperimentalEvidence({payload,checkpoint,policy,envelope}),true);
const {signatures,...body}=JSON.parse(envelope);
const message=Buffer.from(JSON.stringify(body));
const signature=Buffer.from(signatures[0].value,'base64');

// RFC 9881, fixed ML-DSA-65 SPKI header and 1952 raw public-key bytes.
// Assert the full expected prefix/size rather than slice arbitrary DER.
const prefix=Buffer.from('308207b2300b0609608648016503040312038207a100','hex');
const der=publicKey.export({format:'der',type:'spki'});
assert.equal(der.length,prefix.length+1952);
assert.ok(der.subarray(0,prefix.length).equals(prefix));
const raw=der.subarray(prefix.length);
const input={publicKey:raw.toString('base64'),message:message.toString('base64'),
  signature:signature.toString('base64')};
const result=spawnSync(oracle,[],{input:JSON.stringify(input),encoding:'utf8',
  timeout:30000,maxBuffer:1024*1024});
assert.ifError(result.error);
assert.equal(result.status,0,result.stderr);
const response=JSON.parse(result.stdout);
assert.equal(response.message,input.message);
const remoteRaw=Buffer.from(response.publicKey,'base64');
const remoteSignature=Buffer.from(response.signature,'base64');
assert.equal(remoteRaw.length,1952);
assert.equal(remoteSignature.length,3309);
assert.ok(!remoteRaw.equals(raw),'oracle must generate a separate ephemeral key');
const remotePem=createPublicKey({key:Buffer.concat([prefix,remoteRaw]),format:'der',type:'spki'})
  .export({format:'pem',type:'spki'}).toString();
const suite=getExperimentalSignatureSuite('ML-DSA-65');
const remoteKey=suite.parsePublicKey(remotePem);
assert.equal(suite.verify(message,remoteKey,remoteSignature),true);
assert.equal(suite.verify(Buffer.concat([message,Buffer.from('x')]),remoteKey,remoteSignature),false);
const changed=Buffer.from(remoteSignature);changed[0]^=1;
assert.equal(suite.verify(message,remoteKey,changed),false);
assert.equal(suite.verify(message,suite.parsePublicKey(publicKeyPem),remoteSignature),false);
console.log('ML-DSA-65 interoperability: EI envelope -> CIRCL, CIRCL -> EI suite; negative controls passed.');
