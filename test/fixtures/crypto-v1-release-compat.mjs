import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

// Explicit isolated published-package comparison, never a production migration.
// The baseline files are pinned to the reviewed stable v1.1.0 release source
// 97b6512205367b027e418f20b73e77c802fd0816. Git blob hashes are identity
// checks against that independently selected baseline, not a signing protocol.
const baselinePins={
  'scripts/lib/generic-runtime-wake.mjs':'677db590a16268f1c2ba3c5bff5fc018625dba21',
  'scripts/lib/github-webhook.mjs':'cc7d34c17a505fc6acefea411b9c80b8394ba81e',
  'scripts/lib/wake-signature.mjs':'da51552730129e36532436f1d04ff03bba272a04',
  'scripts/lib/mcp-occurrence-archive.mjs':'680fcb31f36a845d2e335868aa7896ab694e4656',
  'scripts/lib/mcp-occurrence-archive-bundle.mjs':'4e307391286193fa04cf6f85a86abada1e1a2f35',
  'scripts/lib/postgres-audit-archive-bundle.mjs':'904c8e38ff8aba4267b70a6c04f7748515b1d9af',
  'scripts/lib/audit-proof-window.mjs':'2227cf2b57c8c78c5b42a78915f9be6e510e1150',
};
const candidate=path.resolve(import.meta.dirname,'../..');
assert.ok(process.env.EI_V1_CRYPTO_BASELINE,'explicit isolated published baseline required');
const baseline=path.resolve(process.env.EI_V1_CRYPTO_BASELINE);
assert.notEqual(baseline,candidate);
const manifest=JSON.parse(readFileSync(path.join(baseline,'package.json'),'utf8'));
assert.equal(manifest.name,'mcp-event-intelligence');assert.equal(manifest.version,'1.1.0');
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
for(const [file,pin] of Object.entries(baselinePins)){
  assert.equal(blob(readFileSync(path.join(baseline,file))),pin,'published baseline source mismatch: '+file);
}
const load=(root,file)=>import(pathToFileURL(path.join(root,file)).href);
const get=async root=>({
  protocol:await load(root,'dist/src/intelligenceProtocol/index.js'),
  wake:await load(root,'scripts/lib/generic-runtime-wake.mjs'),
  github:await load(root,'scripts/lib/github-webhook.mjs'),
  archive:await load(root,'scripts/lib/mcp-occurrence-archive.mjs'),
  source:await load(root,'scripts/lib/mcp-occurrence-archive-bundle.mjs'),
  audit:await load(root,'scripts/lib/postgres-audit-archive-bundle.mjs'),
});
const old=await get(baseline),next=await get(candidate);
const scopeId='isolated-crypto-compatibility';
const keyId='fixture-witness';
const pair=generateKeyPairSync('ed25519');
const privateKeyPem=pair.privateKey.export({format:'pem',type:'pkcs8'}).toString();
const trustedPublicKeyPem=pair.publicKey.export({format:'pem',type:'spki'}).toString();
const bytes=x=>Buffer.from(JSON.stringify(x)+'\n');
const auditRows=async lib=>{
  const chain=new lib.protocol.AuditChain();
  for(let i=0;i<3;i++)await chain.append({
    auditId:'audit-'+i,traceId:'trace-fixture',timestamp:'2026-01-01T00:00:00.000Z',
    kind:'trigger.created',entityType:'trigger',entityId:'trigger-'+i,
    details:{nested:{b:'é',a:i},values:[i,true,null]},
  });
  assert.equal(await chain.verify(),true);return chain.list();
};
const oldAudit=await auditRows(old),newAudit=await auditRows(next);
assert.deepEqual(bytes(newAudit),bytes(oldAudit));
assert.equal(await new next.protocol.AuditChain(oldAudit).verify(),true);
assert.equal(await new old.protocol.AuditChain(newAudit).verify(),true);
const auditCp={scopeId,firstHash:oldAudit[0].hash,endSequence:2,headHash:oldAudit[2].hash};
const auditBytes=bytes({schema:'event-intelligence.postgres-audit-bundle.v1',checkpoint:auditCp,
  pageSize:3,maxBytes:65536,pages:[{scopeId,afterSequence:-1,previousHash:null,limit:3,
    records:oldAudit,endSequence:2,headHash:auditCp.headHash,hasMore:false}]});

const schema='event-intelligence.mcp-occurrence-archive.v1';
const genesis=old.archive.mcpArchiveGenesis(scopeId);
assert.equal(next.archive.mcpArchiveGenesis(scopeId),genesis);
const records=[1,2,3].map(i=>JSON.stringify({sequence:i,serverId:'fixture-provider',subscriptionId:'sub',
  event:{eventId:'event-'+i,name:'fixture.changed',timestamp:'2026-01-01T00:00:00.000Z',data:{i,label:'é'}}}));
let head=genesis;
for(const raw of records){
  const before=old.archive.mcpArchiveRecordHash(scopeId,head,raw);
  assert.equal(next.archive.mcpArchiveRecordHash(scopeId,head,raw),before);
  // Lossless numeric text commitment: distinct raw values must not collapse.
  const a=raw.replace('"i":','"large":9007199254740992,"i":');
  const b=raw.replace('"i":','"large":9007199254740993,"i":');
  assert.notEqual(old.archive.mcpArchiveRecordHash(scopeId,head,a),old.archive.mcpArchiveRecordHash(scopeId,head,b));
  for(const payload of [a,b])assert.equal(next.archive.mcpArchiveRecordHash(scopeId,head,payload),
    old.archive.mcpArchiveRecordHash(scopeId,head,payload));
  head=before;
}
const sourceCp={schema,scopeId,genesisHash:genesis,endSequence:3,headHash:head};
const sourceBytes=bytes({schema:'event-intelligence.mcp-occurrence-bundle.v1',checkpoint:sourceCp,
  pageSize:3,maxBytes:65536,pages:[{schema,scopeId,afterSequence:0,previousHash:genesis,
    limit:3,records,endSequence:3,headHash:head,hasMore:false}]});

async function crossWitness(name,oldLib,newLib,signName,verifyName,archiveBytes,trustedCheckpoint){
  const args={archiveBytes,trustedCheckpoint,privateKeyPem,keyId};
  const before=await oldLib[signName](args),after=await newLib[signName](args);
  assert.deepEqual(bytes(after),bytes(before),name+' exact signed envelope drift');
  const verifyArgs={archiveBytes,trustedCheckpoint,trustedPublicKeyPem,expectedKeyId:keyId,expectedScopeId:scopeId};
  for(const [lib,witness] of [[oldLib,after],[newLib,before]]){
    assert.equal(await lib[verifyName]({...verifyArgs,witness}),true);
    for(const bad of [
      {archiveBytes:Buffer.concat([archiveBytes,Buffer.from(' ')])},
      {expectedScopeId:'different-tenant'},
      {expectedKeyId:'other-key'},
      {trustedPublicKeyPem:generateKeyPairSync('ed25519').publicKey.export({format:'pem',type:'spki'}).toString()},
      {witness:{...witness,signature:'A'.repeat(86)+'=='}},
    ])assert.equal(await lib[verifyName]({...verifyArgs,witness,...bad}),false,name+' negative control');
  }
  return {name,exactWitnessBytes:true,bidirectional:true,negativeControls:10};
}
const witnesses=[
  await crossWitness('audit',old.audit,next.audit,'signPostgresAuditArchiveWitness','verifyPostgresAuditArchiveWitness',auditBytes,auditCp),
  await crossWitness('source',old.source,next.source,'signMcpOccurrenceArchiveWitness','verifyMcpOccurrenceArchiveWitness',sourceBytes,sourceCp),
];

// RFC 4231 test case 1 HMAC-SHA-256 (public test key/message).
const raw=Buffer.from('Hi There'),secret=Buffer.alloc(20,0x0b);
const signature='sha256=b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7';
for(const lib of [old,next]){
  const verify=lib.github.verifyGitHubWebhookSignature;
  assert.equal(verify(raw,signature,secret),true);
  for(const bad of [signature+'00',signature.toUpperCase(),signature.slice(0,-1),'sha1='+signature.slice(7)])
    assert.equal(verify(raw,bad,secret),false);
  assert.equal(verify(Buffer.from('Hi there'),signature,secret),false);
}
const match={matchId:'match-fixture',triggerId:'trigger-fixture',triggerVersion:'1',
  updatedAt:'2026-01-01T00:00:00.000Z',sourceEvents:[{
    serverId:'fixture',sourceEventId:'event-1',eventName:'fixture.changed',traceId:'trace-fixture',
  }]};
const definition={target:{runtime:'host',kind:'task',id:'fixture'}};
const capture=async lib=>{
  const packet=lib.wake.buildGenericRuntimeWakePacket({wakeId:'wake-fixture',match,definition});
  let captured;
  const deliver=lib.wake.createSignedRuntimeWakeDeliverer({
    url:'https://example.invalid/wake',secret:'fixture-secret-not-an-operational-key',
    now:()=>1767225600000,fetchFn:async(url,request)=>{
      captured={url,request};return {ok:true,json:async()=>({runtimeReceiptId:'fixture-receipt'})};
    },
  });
  const result=await deliver(packet);return {captured,result};
};
const before=await capture(old),after=await capture(next);
assert.deepEqual(bytes(after),bytes(before));
assert.match(after.captured.request.headers['X-Event-Wake-Signature'],/^v1=[a-f0-9]{64}$/);

console.log(JSON.stringify({schema:'ei.experimental.published-v1-crypto-compat.v1',
  baselineVersion:manifest.version,baselineSource:'97b6512205367b027e418f20b73e77c802fd0816',
  baselinePinnedFiles:Object.keys(baselinePins).length,node:process.version,
  auditChainRecords:oldAudit.length,sourceChainRecords:records.length,
  exactNumericTextCommitment:true,witnesses,githubRfc4231:true,genericWakeExactWire:true,
  persistedHashMigrationPerformed:false,productionCertified:false}));
