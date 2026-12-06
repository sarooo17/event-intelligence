import assert from 'node:assert/strict';
import test from 'node:test';
import {generateKeyPairSync,verify} from 'node:crypto';
import {signExperimentalEvidence,verifyExperimentalEvidence} from '../scripts/evidence/crypto-envelope-v2.mjs';

const key=()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  return {privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString(),
    publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString()};
};
const fixture=()=>{
  const a=key(),b=key();
  const payload=Buffer.from('original archive bytes\n');
  const checkpoint=Buffer.from('independently pinned checkpoint bytes\n');
  const policy={purpose:'audit-archive',scopeId:'tenant-a',requiredSigners:[
    {algorithm:'Ed25519',keyId:'b',publicKeyPem:b.publicKeyPem},
    {algorithm:'Ed25519',keyId:'a',publicKeyPem:a.publicKeyPem},
  ]};
  const signers=[{keyId:'a',privateKeyPem:a.privateKeyPem},{keyId:'b',privateKeyPem:b.privateKeyPem}];
  const inputs={payload,checkpoint,policy};
  const envelope=signExperimentalEvidence({...inputs,signers});
  const verifyInput=extra=>verifyExperimentalEvidence({envelope,...inputs,...extra});
  const mutate=fn=>{
    const copy=JSON.parse(envelope);fn(copy);
    return Buffer.from(JSON.stringify(copy));
  };
  return {a,b,inputs,signers,envelope,verifyInput,mutate};
};

test('experimental envelope is canonical and all signers sign the same bound transcript',()=>{
  const f=fixture(),decoded=JSON.parse(f.envelope);
  assert.equal(f.verifyInput({}),true);
  assert.deepEqual(decoded.requiredSigners.map(x=>x.keyId),['a','b']);
  const {signatures,...body}=decoded;
  for(const entry of signatures){
    const pinned=f.inputs.policy.requiredSigners.find(x=>x.keyId===entry.keyId);
    assert.equal(verify(null,Buffer.from(JSON.stringify(body)),pinned.publicKeyPem,
      Buffer.from(entry.value,'base64')),true);
  }
  assert.deepEqual(signExperimentalEvidence({...f.inputs,signers:[...f.signers].reverse()}),f.envelope);
});

test('wrong purpose, scope, checkpoint, payload, key or signer policy refuses',()=>{
  const f=fixture(),{policy}=f.inputs;
  for(const changed of [
    {payload:Buffer.from('changed')},{checkpoint:Buffer.from('old checkpoint')},
    {policy:{...policy,purpose:'mcp-occurrence-archive'}},
    {policy:{...policy,scopeId:'tenant-b'}},
    {policy:{...policy,requiredSigners:policy.requiredSigners.slice(0,1)}},
    {policy:{...policy,requiredSigners:policy.requiredSigners.map((x,i)=>i===0?{...x,publicKeyPem:key().publicKeyPem}:x)}},
    {policy:{...policy,requiredSigners:policy.requiredSigners.map(x=>({...x,algorithm:'ML-DSA-65'}))}},
  ])assert.equal(f.verifyInput(changed),false);
  assert.throws(()=>signExperimentalEvidence({...f.inputs,signers:f.signers.slice(0,1)}));
  assert.throws(()=>signExperimentalEvidence({...f.inputs,signers:f.signers.map(x=>({...x,privateKeyPem:f.a.privateKeyPem}))}));
});

test('signature stripping, substitution, duplicate keys and noncanonical encodings refuse',()=>{
  const f=fixture();
  const changes=[
    x=>x.signatures.pop(),
    x=>x.signatures.reverse(),
    x=>{x.signatures[1]=x.signatures[0];},
    x=>{x.signatures[0].algorithm='none';},
    x=>{x.signatures[0].value=Buffer.alloc(64).toString('base64');},
    x=>{x.requiredSigners.pop();x.signatures.pop();},
    x=>{x.payload.algorithm='SHA-256';},
    x=>{x.extra='unsigned';},
    x=>{x.requiredSigners[0].keyFingerprint='0'.repeat(96);},
  ];
  for(const change of changes)assert.equal(f.verifyInput({envelope:f.mutate(change)}),false);
  for(const envelope of [
    Buffer.from(f.envelope.toString().replace('"schema":','"schema":"evil","schema":')),
    Buffer.concat([f.envelope,Buffer.from('\n')]),
    Buffer.alloc(32769),Buffer.from([0xff,0xff]),
  ])assert.equal(f.verifyInput({envelope}),false);
});

test('duplicate actual key cannot satisfy two signer slots; v2 is bounded and fail closed',()=>{
  const f=fixture(),{policy}=f.inputs;
  const duplicate={...policy,requiredSigners:policy.requiredSigners.map(x=>({...x,publicKeyPem:f.a.publicKeyPem}))};
  assert.throws(()=>signExperimentalEvidence({...f.inputs,policy:duplicate,signers:f.signers}),/Duplicate/);
  assert.equal(f.verifyInput({policy:duplicate}),false);
  assert.equal(f.verifyInput({checkpoint:Buffer.alloc(65537)}),false);
  assert.equal(f.verifyInput({payload:Buffer.alloc(0)}),false);
  assert.equal(f.verifyInput({policy:undefined}),false);
});


test('explicit policy rotation never makes old and new envelopes interchangeable',()=>{
  const f=fixture(),oldPolicy=f.inputs.policy,replacement=key();
  const nextPolicy={...oldPolicy,requiredSigners:oldPolicy.requiredSigners.map(signer=>
    signer.keyId==='a'?{...signer,keyId:'a-next',publicKeyPem:replacement.publicKeyPem}:signer)};
  const nextSigners=f.signers.map(signer=>signer.keyId==='a'
    ?{keyId:'a-next',privateKeyPem:replacement.privateKeyPem}:signer);
  const nextInputs={...f.inputs,policy:nextPolicy};
  const next=signExperimentalEvidence({...nextInputs,signers:nextSigners});
  assert.equal(verifyExperimentalEvidence({...nextInputs,envelope:next}),true);
  assert.equal(verifyExperimentalEvidence({...nextInputs,envelope:f.envelope}),false);
  assert.equal(verifyExperimentalEvidence({...f.inputs,envelope:next}),false);
  // Old mathematical verification is possible; this primitive has NO
  // authenticated time or revocation status and cannot authorize history.
  assert.equal(f.verifyInput({}),true);

  const reusedIdPolicy={...oldPolicy,requiredSigners:oldPolicy.requiredSigners.map(signer=>
    signer.keyId==='a'?{...signer,publicKeyPem:replacement.publicKeyPem}:signer)};
  assert.equal(f.verifyInput({policy:reusedIdPolicy}),false);
  const stripped=f.mutate(value=>{
    value.requiredSigners=value.requiredSigners.filter(signer=>signer.keyId!=='a');
    value.signatures=value.signatures.filter(signer=>signer.keyId!=='a');
  });
  assert.equal(verifyExperimentalEvidence({...nextInputs,envelope:stripped}),false);
  assert.equal(f.verifyInput({envelope:stripped}),false);
  assert.equal(verifyExperimentalEvidence({...nextInputs,envelope:next,
    checkpoint:Buffer.from('different independently pinned checkpoint')}),false);
});
