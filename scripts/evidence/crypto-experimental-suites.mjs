import {createPrivateKey,createPublicKey,generateKeyPairSync,sign,verify} from 'node:crypto';
import {getSignatureSuite} from '../lib/crypto-signature-suites.mjs';

// Only the repository-local evidence prototype can select this suite.
// The legacy v1 registry remains closed to Ed25519.
const KEY_TYPE='ml-dsa-65';
const SIZE=3309;
const validKey=(key,type)=>key?.type===type&&key.asymmetricKeyType===KEY_TYPE;
const ML_DSA_65=Object.freeze({
  id:'ML-DSA-65',signatureBytes:SIZE,
  parsePrivateKey(pem){
    const key=createPrivateKey(pem);
    if(!validKey(key,'private'))throw new TypeError('Expected ML-DSA-65 private key');
    return key;
  },
  parsePublicKey(pem){
    const key=createPublicKey(pem);
    if(!validKey(key,'public'))throw new TypeError('Expected ML-DSA-65 public key');
    return key;
  },
  sign(message,key){
    if(!Buffer.isBuffer(message)||!validKey(key,'private'))throw new TypeError('Invalid ML-DSA-65 signing input');
    const result=sign(null,message,key);
    if(result.length!==SIZE)throw Error('Invalid ML-DSA-65 signature size');
    return result;
  },
  verify(message,key,signature){
    if(!Buffer.isBuffer(message)||!validKey(key,'public')||
       !Buffer.isBuffer(signature)||signature.length!==SIZE)return false;
    return verify(null,message,key,signature);
  },
});

// An actual provider operation, not a version check or a list of hashes.
// Never create operational keys here. A fresh ephemeral pair is discarded.
// This is capability evidence, not independent algorithm validation.
export function probeExperimentalMlDsa65(){
  try{
    const {privateKey,publicKey}=generateKeyPairSync(KEY_TYPE);
    const secret=ML_DSA_65.parsePrivateKey(privateKey.export({format:'pem',type:'pkcs8'}));
    const pub=ML_DSA_65.parsePublicKey(publicKey.export({format:'pem',type:'spki'}));
    const message=Buffer.from('ei.experimental.ml-dsa-65.capability.v1');
    const signature=ML_DSA_65.sign(message,secret);
    return ML_DSA_65.verify(message,pub,signature)&&
      !ML_DSA_65.verify(Buffer.from('different message'),pub,signature);
  }catch{return false;}
}

// No fallback, even if the native provider cannot import/verify this key.
// Actual operations fail closed; the probe is not cached or used to select
// a weaker policy. Verifiers do not need private-key generation capability.
export function getExperimentalSignatureSuite(id){
  if(id===ML_DSA_65.id)return ML_DSA_65;
  return getSignatureSuite(id);
}
