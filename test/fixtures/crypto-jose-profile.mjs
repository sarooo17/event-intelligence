import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign,verify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {GeneralSign,generalVerify,flattenedVerify,importPKCS8,importSPKI} from 'jose';
import {probeExperimentalMlDsa65} from '../../scripts/evidence/crypto-experimental-suites.mjs';

// Test-only evaluation of RFC 7515/9864/9964 General JWS serialization.
// No conversion/relabeling of existing private evidence envelopes.
// JOSE and native Node verify independently assembled transcripts; both
// may share the same underlying OpenSSL implementation. CIRCL tests cover
// independent ML-DSA primitives separately.
const lock=JSON.parse(readFileSync(new URL('../../package-lock.json',import.meta.url),'utf8'));
const installed=JSON.parse(readFileSync(new URL('../../node_modules/jose/package.json',import.meta.url),'utf8'));
assert.equal(lock.packages['node_modules/jose'].version,'6.2.12');
assert.equal(installed.version,'6.2.12');
assert.equal(probeExperimentalMlDsa65(),true,'native ML-DSA-65 required');
const bytes=x=>Buffer.from(JSON.stringify(x));
const b64=x=>Buffer.from(x).toString('base64url');
const hash=x=>createHash('sha384').update(x).digest('hex');
const exact=(x,fields)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&
  Object.keys(x).length===fields.length&&fields.every(k=>Object.hasOwn(x,k));
const keys=[
  {kid:'classical',alg:'Ed25519',...generateKeyPairSync('ed25519'),sigBytes:64},
  {kid:'pq',alg:'ML-DSA-65',...generateKeyPairSync('ml-dsa-65'),sigBytes:3309},
];
const policy={purpose:'audit-archive',scopeId:'isolated-jose-probe',revision:2,
  requiredSigners:keys.map(k=>({alg:k.alg,kid:k.kid,spkiSha384:hash(k.publicKey.export({format:'der',type:'spki'}))}))};
const checkpoint=Buffer.from('synthetic pinned checkpoint');
const archive=Buffer.from('synthetic immutable archive');
const payload=bytes({schema:'ei.experimental.jws-evidence.v1',purpose:policy.purpose,scopeId:policy.scopeId,
  policyRevision:policy.revision,policyDigest:hash(bytes(policy)),checkpoint:{length:checkpoint.length,sha384:hash(checkpoint)},
  archive:{length:archive.length,sha384:hash(archive)},requiredSigners:policy.requiredSigners});
const protectedHeader=k=>({alg:k.alg,kid:k.kid,typ:'ei-evidence+jws'});
const wireHeader=k=>b64(bytes(protectedHeader(k)));
const signingInput=(protected64,payload64)=>Buffer.from(protected64+'.'+payload64,'ascii');
const encoded=b64(payload);
const publicKeys=[],privateKeys=[];
for(const k of keys){
  publicKeys.push(await importSPKI(k.publicKey.export({format:'pem',type:'spki'}).toString(),k.alg));
  privateKeys.push(await importPKCS8(k.privateKey.export({format:'pem',type:'pkcs8'}).toString(),k.alg));
}

// Strict private profile evaluation. Rebuild the protected header and
// payload from independent trusted inputs; never negotiate on sender alg/kid.
// Canonical base64url, no unprotected header, exactly one signature per key.
function shapeMatches(jws){
  return exact(jws,['payload','signatures'])&&jws.payload===encoded&&
    Array.isArray(jws.signatures)&&jws.signatures.length===keys.length&&
    jws.signatures.every((s,i)=>exact(s,['protected','signature'])&&
      s.protected===wireHeader(keys[i])&&typeof s.signature==='string'&&
      s.signature.length===Math.ceil(keys[i].sigBytes*4/3)&&
      Buffer.from(s.signature,'base64url').length===keys[i].sigBytes&&
      b64(Buffer.from(s.signature,'base64url'))===s.signature);
}
function nativeAll(jws){
  if(!shapeMatches(jws))return false;
  return jws.signatures.every((s,i)=>verify(null,signingInput(s.protected,jws.payload),
    keys[i].publicKey,Buffer.from(s.signature,'base64url')));
}
async function joseAll(jws){
  try{
    if(!shapeMatches(jws))return false;
    for(let i=0;i<keys.length;i++){
      const s=jws.signatures[i];
      const verified=await flattenedVerify({...s,payload:jws.payload},publicKeys[i],{algorithms:[keys[i].alg]});
      if(!Buffer.from(verified.payload).equals(payload)||
        !bytes(verified.protectedHeader).equals(bytes(protectedHeader(keys[i]))))return false;
    }
    return true;
  }catch{return false;}
}

// Third-party JOSE library -> native signature verification.
const general=new GeneralSign(payload);
for(let i=0;i<keys.length;i++)general.addSignature(privateKeys[i]).setProtectedHeader(protectedHeader(keys[i]));
const fromJose=await general.sign();
assert.equal(nativeAll(fromJose),true);
assert.equal(await joseAll(fromJose),true);

// Native signing of RFC 7515 input -> independent JOSE serializer/parser.
const fromNative={payload:encoded,signatures:keys.map(k=>{
  const protected64=wireHeader(k);
  return {protected:protected64,signature:b64(sign(null,signingInput(protected64,encoded),k.privateKey))};
})};
assert.equal(await joseAll(fromNative),true);
assert.equal(nativeAll(fromNative),true);

// General JWS verifies ANY accepted signature; it is not an all-required
// hybrid policy. Demonstrate the concrete stripping pitfall in the library.
const stripped={payload:fromJose.payload,signatures:[fromJose.signatures[0]]};
assert.deepEqual(Buffer.from((await generalVerify(stripped,publicKeys[0],{algorithms:['Ed25519']})).payload),payload);
const mutatedSignature=s=>{const b=Buffer.from(s.signature,'base64url');b[0]^=1;return {...s,signature:b64(b)};};
const negatives=[
  stripped,
  {...fromJose,signatures:[fromJose.signatures[1]]},
  {...fromJose,signatures:[fromJose.signatures[0],fromJose.signatures[0]]},
  {...fromJose,signatures:[...fromJose.signatures].reverse()},
  {...fromJose,signatures:[fromJose.signatures[0],mutatedSignature(fromJose.signatures[1])]},
  {...fromJose,payload:b64(bytes({...JSON.parse(payload),scopeId:'other-scope'}))},
  {...fromJose,payload:b64(bytes({...JSON.parse(payload),policyRevision:1}))},
  {...fromJose,payload:b64(bytes({...JSON.parse(payload),archive:{length:archive.length,sha384:'0'.repeat(96)}}))},
  {...fromJose,signatures:[{...fromJose.signatures[0],header:{kid:'untrusted'}},fromJose.signatures[1]]},
  {...fromJose,signatures:[{...fromJose.signatures[0],protected:b64(bytes({alg:'none',kid:'classical',typ:'ei-evidence+jws'}))},fromJose.signatures[1]]},
  {...fromJose,signatures:[{...fromJose.signatures[0],protected:b64(bytes({...protectedHeader(keys[0]),jku:'https://example.invalid/keys'}))},fromJose.signatures[1]]},
  {...fromJose,signatures:[{...fromJose.signatures[0],signature:fromJose.signatures[0].signature+'='},fromJose.signatures[1]]},
];
for(const candidate of negatives){
  assert.equal(nativeAll(candidate),false);
  assert.equal(await joseAll(candidate),false);
}
console.log(JSON.stringify({schema:'ei.experimental.jose-profile-probe.v1',jose:installed.version,
  node:process.version,openssl:process.versions.openssl,algorithms:keys.map(k=>k.alg),
  joseToNative:true,nativeToJose:true,defaultGeneralVerifyIsNotAllRequired:true,
  allRequiredNegativeControls:negatives.length,publicProfileSelected:false,
  independentPrimitiveCertification:false}));
