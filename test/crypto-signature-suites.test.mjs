import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,sign,verify} from 'node:crypto';
import {getSignatureSuite} from '../scripts/lib/crypto-signature-suites.mjs';

// RFC 8032 section 7.1, TEST 1: empty message, fixed public key/signature.
// Public test vector only; no operational private keys.
const publicDer=Buffer.from('302a300506032b6570032100' +
  'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a','hex');
const publicPem='-----BEGIN PUBLIC KEY-----\n'+publicDer.toString('base64')+'\n-----END PUBLIC KEY-----\n';
const known=Buffer.from('e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155' +
  '5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b','hex');

test('legacy Ed25519 suite verifies independent RFC vector; rejects mutations',()=>{
  const suite=getSignatureSuite('Ed25519');
  assert.equal(suite.signatureBytes,64);
  const key=suite.parsePublicKey(publicPem);
  assert.equal(suite.verify(Buffer.alloc(0),key,known),true);
  assert.equal(suite.verify(Buffer.from('different'),key,known),false);
  assert.equal(suite.verify(Buffer.alloc(0),key,known.subarray(0,63)),false);
  const changed=Buffer.from(known);changed[0]^=1;
  assert.equal(suite.verify(Buffer.alloc(0),key,changed),false);
});

test('legacy suite is deterministic and interoperable with existing native v1 signatures',()=>{
  const suite=getSignatureSuite('Ed25519');
  const pair=generateKeyPairSync('ed25519');
  const key=suite.parsePrivateKey(pair.privateKey.export({type:'pkcs8',format:'pem'}));
  const pub=suite.parsePublicKey(pair.publicKey.export({type:'spki',format:'pem'}));
  const message=Buffer.from('ei v1 exact bytes');
  const before=sign(null,message,pair.privateKey);
  const after=suite.sign(message,key);
  assert.deepEqual(after,before);
  assert.equal(verify(null,message,pair.publicKey,after),true);
  assert.equal(suite.verify(message,pub,before),true);
  assert.equal(suite.verify(message,generateKeyPairSync('ed25519').publicKey,before),false);
});

test('unknown suites and mismatched keys refuse; no fallback or mutable registry',()=>{
  for(const name of [undefined,null,'none','ed25519','Ed448','ML-DSA-65','__proto__','constructor']){
    assert.throws(()=>getSignatureSuite(name),/Unsupported signature suite/);
  }
  const suite=getSignatureSuite('Ed25519');
  assert.equal(Object.isFrozen(suite),true);
  const wrong=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  assert.throws(()=>suite.parsePrivateKey(wrong.privateKey.export({type:'pkcs8',format:'pem'})),/Ed25519/);
  assert.throws(()=>suite.parsePublicKey(wrong.publicKey.export({type:'spki',format:'pem'})),/Ed25519/);
  assert.throws(()=>suite.sign(Buffer.alloc(0),wrong.privateKey),/Ed25519/);
  assert.equal(suite.verify(Buffer.alloc(0),wrong.publicKey,known),false);
});
