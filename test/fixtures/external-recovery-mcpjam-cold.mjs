// Separate cold process for the bounded external recovery experiment.
// Receives an ephemeral session token only over stdin; never logs it.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {createLegacyRecoveryHostBridge,openLegacyHostGapJournal,prepareLegacyHostRecovery,
  sealLegacyOfflineResetContract} from '../../scripts/legacy-recovery-host.mjs';

let db,stage='load';
try{
  const {root,token,actor,bind,journalParams,initialCursor,wake,expectedCursor,connectionId,serverId,name}
    =JSON.parse(readFileSync(0,'utf8'));
  const {runtimeId,tenantId,scopeId,ownerPrincipalId,authorityEpoch}=actor;
  db=new DatabaseSync(path.join(root,'host.sqlite'));
  db.exec('PRAGMA synchronous=FULL;');
  const persisted=db.prepare('SELECT cursor,epoch FROM checkpoint').get();
  assert.equal(persisted.cursor,expectedCursor);
  assert.equal(persisted.epoch,authorityEpoch);
  const sourceDir=path.join(root,'old'),resetDir=path.join(root,'reset');
  const host=createLegacyRecoveryHostBridge({runtimeId,tenantId,scopeId,
    authority:{assertExclusive:async binding=>({...binding,exclusive:true,epoch:authorityEpoch})},
    receipts:{lookup:async req=>{
      const row=db.prepare("SELECT proof FROM effects WHERE receiptId=? AND generation='old'").get(req.receiptId);
      return row?JSON.parse(row.proof):null;
    }},
    source:{attestContinuity:async evidence=>{
      if(evidence.legacyCursor!==initialCursor||evidence.archivedEventIdsSha256!==bind.sourceIdentitySha256||
         evidence.archivedEventCount!==1||evidence.connectionId!==connectionId||
         evidence.serverId!==serverId||evidence.eventName!==name)return null;
      return {...evidence,stableEventIds:true,immutableEventIdMapping:true,cursorPortableToTargetVersion:true,
        completeReplayThroughLegacyCursor:true,noUnreportedGaps:true,supportsPolling:true};
    }},
    checkpoints:{readDurable:async()=>{
      const row=db.prepare('SELECT cursor,epoch FROM checkpoint').get();
      return row?{runtimeId,tenantId,scopeId,connectionId,eventName:name,
        cursor:row.cursor,epoch:row.epoch,durable:true,gapUnresolved:false,truncated:false}:null;
    }},
  });
  const journal=await openLegacyHostGapJournal({...journalParams,mode:'open'});
  const cold=await prepareLegacyHostRecovery({host,journal,sourceDir,...bind});
  const reset=await sealLegacyOfflineResetContract({rehearsal:cold,directory:resetDir,mode:'open',ownerPrincipalId});
  stage='receipt';
  let effectCalls=0;
  const dispatch={...actor,...wake,hostEffectContract:'idempotent-durable-receipt',
    assertLiveAuthority:async()=>({...actor,exclusive:true}),
    lookupHostReceipt:async req=>{
      const row=db.prepare("SELECT proof FROM effects WHERE receiptId=? AND generation='new'").get(req.receiptId);
      return row?{...JSON.parse(row.proof),outcome:'durable',state:'durable'}:{outcome:'absent'};
    },
    performHostEffect:async()=>{effectCalls++;throw Error('DUPLICATE_EFFECT');}};
  assert.equal((await reset.dispatchScopedEffect(dispatch)).additionalHostEffects,0);
  await assert.rejects(reset.dispatchScopedEffect({...dispatch,ownerPrincipalId:'other-owner'}));
  await assert.rejects(reset.dispatchScopedEffect({...dispatch,tenantId:'other-tenant'}));
  assert.equal(effectCalls,0);
  stage='remote-cold-poll';
  let providerCalls=0;
  const remote={connectionId,serverId,async request(method,params){
    providerCalls++;
    const response=await fetch('https://mcp-events.mcpjam.com/mcp',{method:'POST',
      redirect:'error',signal:AbortSignal.timeout(15000),headers:{
        'content-type':'application/json',accept:'application/json',authorization:'Bearer '+token,
        'mcp-protocol-version':'2026-07-28','mcp-method':method,'mcp-name':name,
      },body:JSON.stringify({jsonrpc:'2.0',id:providerCalls,method,params:{...params,_meta:{
        'io.modelcontextprotocol/protocolVersion':'2026-07-28',
        'io.modelcontextprotocol/clientInfo':{name:'ei-recovery-cold-test',version:'1'},
        'io.modelcontextprotocol/clientCapabilities':{extensions:{'io.modelcontextprotocol/events':{}}},
      }}})});
    if(!response.ok)throw Error('REMOTE_REFUSAL');
    const data=await response.json();
    if(data.error||!data.result||data.id!==providerCalls)throw Error('REMOTE_REFUSAL');
    return data.result;
  }};
  const wire=cold.wrapConnection(remote);
  const reply=await wire.request('events/poll',{name,arguments:{},cursor:persisted.cursor,maxEvents:10});
  assert.equal(reply.truncated,false);assert.equal(reply.hasMore,false);assert.deepEqual(reply.events,[]);
  db.prepare('UPDATE checkpoint SET cursor=? WHERE epoch=?').run(reply.cursor,authorityEpoch);
  await cold.acknowledgePersistedCheckpoint({connectionId,eventName:name,cursor:reply.cursor});
  stage='refusal';
  // A stale (previous) source cursor must not reach remote transport or be
  // silently treated as a fresh checkpoint, even in a restarted process.
  const calls=providerCalls;
  await assert.rejects(wire.request('events/poll',{name,arguments:{},cursor:initialCursor,maxEvents:10}));
  assert.equal(providerCalls,calls);
  assert.equal((await journal.status()).state,'blocked');
  await assert.rejects(wire.request('events/poll',{name,arguments:{},cursor:reply.cursor,maxEvents:10}));
  assert.equal(providerCalls,calls);
  assert.equal(db.prepare("SELECT count(*) AS n FROM effects WHERE generation='old'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM effects WHERE generation='new'").get().n,1);
  assert.equal(cold.safeToResumeOrDeploy,false);
  console.log(JSON.stringify({processRestartVerified:true,remoteCheckpointReplayEmpty:true,
    staleCursorRefusedBeforeRpc:true,foreignActorRefused:true,oldEffectCount:1,newEffectCount:1}));
}catch{
  console.error('Cold recovery child refused at stage: '+stage);
  process.exitCode=1;
}finally{if(db)db.close();}
