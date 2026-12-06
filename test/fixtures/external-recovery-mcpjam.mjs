// Opt-in bounded integration against a public, independently operated demo.
// No customer data, real effects, deployment, or claimed certification.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rm} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {stageLegacyWatchesPaused} from '../../scripts/host-recovery.mjs';
import {createEventIntelligence} from '../../scripts/embedded-host-kit.mjs';
import {createLegacyRecoveryHostBridge,openLegacyHostGapJournal,prepareLegacyHostRecovery,
  sealLegacyOfflineResetContract} from '../../scripts/legacy-recovery-host.mjs';
import {inspectLegacyJsonlStore} from '../../scripts/lib/v011-jsonl-upgrade-preflight.mjs';

const origin='https://mcp-events.mcpjam.com';
const version='2026-07-28',name='demo.ping',connectionId='external-demo',serverId='external-mcpjam';
const runtimeId='isolated-sqlite-host',tenantId='isolated-test',ownerPrincipalId='test-owner';
const authorityEpoch=randomUUID(),scopeId='default';
const hash=x=>createHash('sha256').update(x).digest('hex');
const requireTrue=(x,code)=>{if(!x)throw Error(code);};
let stage='session',token,sequence=0,db,old,root;
const request=async(url,options)=>{
  const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
  requireTrue(response.ok,'HTTP_'+response.status);
  const bytes=await response.arrayBuffer();
  requireTrue(bytes.byteLength<=1024*1024,'RESPONSE_TOO_LARGE');
  return JSON.parse(Buffer.from(bytes).toString('utf8'));
};
const rpc=async(method,params={},route)=>{
  const id=++sequence;
  const headers={'content-type':'application/json',accept:'application/json',
    authorization:'Bearer '+token,'mcp-protocol-version':version,'mcp-method':method};
  if(route)headers['mcp-name']=route;
  const body=await request(origin+'/mcp',{method:'POST',headers,body:JSON.stringify({
    jsonrpc:'2.0',id,method,params:{...params,_meta:{
      'io.modelcontextprotocol/protocolVersion':version,
      'io.modelcontextprotocol/clientInfo':{name:'ei-isolated-recovery-probe',version:'1'},
      'io.modelcontextprotocol/clientCapabilities':{extensions:{'io.modelcontextprotocol/events':{}}},
    }},
  })});
  requireTrue(body.id===id&&!body.error&&body.result,'RPC_REFUSED_'+method);
  return body.result;
};
const poll=async cursor=>rpc('events/poll',{name,arguments:{},cursor,maxEvents:10},name);
const pageCheck=(p,count)=>{
  requireTrue(p.truncated===false&&p.hasMore===false&&typeof p.cursor==='string'&&
    p.cursor.length>0&&Array.isArray(p.events)&&p.events.length===count,'INCOMPLETE_PAGE');
  for(const event of p.events)requireTrue(event.name===name&&typeof event.eventId==='string'&&
    typeof event.timestamp==='string'&&event.data&&typeof event.data==='object','INVALID_EVENT');
};
const send=async message=>{
  const result=await rpc('tools/call',{name:'emit_ping',arguments:{message}},'emit_ping');
  requireTrue(result.isError!==true,'EMIT_REFUSED');
};
const eventDigest=e=>hash(JSON.stringify([e.eventId,e.name,e.timestamp,e.data]));
const openDb=()=>{
  const conn=new DatabaseSync(path.join(root,'host.sqlite'));
  conn.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
  return conn;
};
try{
  const session=await request(origin+'/sessions',{method:'POST'});
  requireTrue(typeof session.token==='string'&&session.token.length>0,'TOKEN_MISSING');
  token=session.token;
  stage='discovery';
  const discovered=await rpc('server/discover');
  requireTrue(discovered.capabilities?.extensions?.['io.modelcontextprotocol/events'],'EVENTS_NOT_ADVERTISED');
  const list=await rpc('events/list');
  requireTrue(list.events?.some(e=>e.name===name&&e.delivery?.includes('poll')),'POLL_NOT_ADVERTISED');
  stage='remote-replay-observation';
  const initial=await poll(null);pageCheck(initial,0);
  const oldMessage='ei-recovery-old-'+randomUUID();
  await send(oldMessage);
  const first=await poll(initial.cursor);pageCheck(first,1);
  const historical=first.events[0];
  requireTrue(historical.data.message===oldMessage,'OLD_EVENT_MISMATCH');
  const newMessage='ei-recovery-new-'+randomUUID();
  await send(newMessage);
  const second=await poll(first.cursor);pageCheck(second,1);
  const fresh=second.events[0];
  requireTrue(fresh.data.message===newMessage&&fresh.eventId!==historical.eventId,'NEW_EVENT_MISMATCH');
  const replay=await poll(initial.cursor);pageCheck(replay,2);
  assert.deepEqual(replay.events.map(eventDigest),[historical,fresh].map(eventDigest));
  // A repeated query under the same externally minted cursor must retain
  // both exact occurrence identities. This is bounded session evidence only.
  const repeated=await poll(initial.cursor);pageCheck(repeated,2);
  assert.deepEqual(repeated.events.map(eventDigest),replay.events.map(eventDigest));

  stage='published-legacy-state';
  root=await mkdtemp(path.join(tmpdir(),'ei-external-recovery-'));
  const sourceDir=path.join(root,'old'),journalDir=path.join(root,'journal'),resetDir=path.join(root,'reset');
  await mkdir(journalDir);await mkdir(resetDir);
  const legacyRoot=process.env.EI_V011_PACKAGE_ROOT;
  requireTrue(legacyRoot,'LEGACY_PACKAGE_REQUIRED');
  const pkg=JSON.parse(await readFile(path.join(legacyRoot,'package.json'),'utf8'));
  assert.equal(pkg.name,'mcp-event-intelligence');assert.equal(pkg.version,'0.11.0');
  const {PersistentEventStore:LegacyStore}=await import(pathToFileURL(path.join(legacyRoot,'scripts/lib/persistent-event-store.mjs')).href);
  old=new LegacyStore(sourceDir);await old.init();
  const triggerId='old-watch',triggerVersion='1',oldWake='old-wake',oldReceipt='old-receipt';
  await old.putTrigger({triggerId,version:triggerVersion,clauses:[{id:'signal',event:name,serverId,arguments:{},where:[]}],
    pattern:{version:'2',root:{kind:'event',ref:'signal'}},withinMs:60000,
    target:{runtime:runtimeId,kind:'task',id:'isolated-task'}});
  await old.setTriggerState(triggerId,triggerVersion,'active',{type:'agent',principal_id:ownerPrincipalId},
    {owner:{type:'owner',principal_id:ownerPrincipalId,tenant_id:tenantId},connectionIds:[connectionId]});
  // Model a conservative checkpoint lag after a durable old effect. The
  // cursor and the occurrence both came from the remote provider, not a fake.
  await old.putMcpClientState({connectionId,serverId,eventName:name,arguments:{},
    subscriptionId:'poll-sub',deliveryMode:'poll',cursor:initial.cursor,truncated:false});
  assert.equal((await old.appendMcpOccurrence(serverId,historical,'poll-sub')).accepted,true);
  db=openDb();
  db.exec('CREATE TABLE effects(receiptId TEXT PRIMARY KEY, eventId TEXT NOT NULL, wakeId TEXT NOT NULL, generation TEXT NOT NULL, proof TEXT NOT NULL); CREATE TABLE checkpoint(cursor TEXT NOT NULL, epoch TEXT NOT NULL);');
  const prior={receiptId:oldReceipt,wakeId:oldWake,runtimeId,tenantId,scopeId,state:'durable',
    principalKind:'system',principalSource:'automation'};
  db.prepare('INSERT INTO effects VALUES(?,?,?,?,?)').run(oldReceipt,historical.eventId,oldWake,'old',JSON.stringify(prior));
  await old.ensureWakeDelivery({wakeId:oldWake,triggerId,triggerVersion,matchId:'old-match',runtime:runtimeId});
  assert.equal((await old.claimWakeDelivery(oldWake,{workerId:'old-worker'})).status,'claimed');
  assert.equal((await old.completeWakeDelivery(oldWake,{workerId:'old-worker',runtimeReceiptId:oldReceipt})).status,'delivered');
  await old.close();old=null;
  const preflight=await inspectLegacyJsonlStore(sourceDir,{declaredVersion:'0.11.0'});
  // Verify an offline copy of the exact old EI archive and the separately
  // committed host ledger before recording the test-only reset approval.
  const backupDir=path.join(root,'sealed-old-copy');
  await cp(sourceDir,backupDir,{recursive:true});
  const backup=await inspectLegacyJsonlStore(backupDir,{declaredVersion:'0.11.0'});
  assert.equal(backup.sourceSnapshotSha256,preflight.sourceSnapshotSha256);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();db=null;
  const hostBackup=path.join(root,'sealed-host.sqlite');
  await cp(path.join(root,'host.sqlite'),hostBackup);
  assert.equal(hash(await readFile(hostBackup)),hash(await readFile(path.join(root,'host.sqlite'))));
  const backupDb=new DatabaseSync(hostBackup,{readOnly:true});
  try{assert.equal(backupDb.prepare("SELECT count(*) AS n FROM effects WHERE generation='old'").get().n,1);}
  finally{backupDb.close();}
  db=openDb();
  const bind={expectedSourceSnapshotSha256:preflight.sourceSnapshotSha256,
    sourceIdentitySha256:hash(JSON.stringify([historical.eventId]))};
  const journalParams={directory:journalDir,tenantId,authorityEpoch,
    sourceSnapshotSha256:bind.expectedSourceSnapshotSha256,sourceIdentitySha256:bind.sourceIdentitySha256};
  const actor={runtimeId,tenantId,scopeId,ownerPrincipalId,authorityEpoch,
    sourceSnapshotSha256:bind.expectedSourceSnapshotSha256,sourceIdentitySha256:bind.sourceIdentitySha256};
  // This is a local isolated host under one process, not a production lease.
  const makeBridge=()=>createLegacyRecoveryHostBridge({runtimeId,tenantId,scopeId,
    authority:{assertExclusive:async binding=>({...binding,exclusive:true,epoch:authorityEpoch})},
    receipts:{lookup:async req=>{
      const row=db.prepare("SELECT proof FROM effects WHERE receiptId=? AND generation='old'").get(req.receiptId);
      return row?JSON.parse(row.proof):null;
    }},
    source:{attestContinuity:async evidence=>{
      // Bounded positive observation only; not independent operator attestation
      // or a provider guarantee across deployments. Verify exact binding first.
      if(evidence.legacyCursor!==initial.cursor||evidence.archivedEventIdsSha256!==bind.sourceIdentitySha256||
         evidence.archivedEventCount!==1||evidence.connectionId!==connectionId||
         evidence.serverId!==serverId||evidence.eventName!==name)return null;
      return {...evidence,stableEventIds:true,immutableEventIdMapping:true,cursorPortableToTargetVersion:true,
        completeReplayThroughLegacyCursor:true,noUnreportedGaps:true,supportsPolling:true};
    }},
    checkpoints:{readDurable:async input=>{
      const row=db.prepare('SELECT cursor,epoch FROM checkpoint').get();
      return row?{runtimeId,tenantId,scopeId,connectionId,eventName:name,
        cursor:row.cursor,epoch:row.epoch,durable:true,gapUnresolved:false,truncated:false}:null;
    }},
  });
  const rehearsalFor=async mode=>prepareLegacyHostRecovery({host:makeBridge(),
    journal:await openLegacyHostGapJournal({...journalParams,mode}),sourceDir,...bind});
  stage='recovery-replay';
  const rehearsal=await rehearsalFor('create');
  const reset=await sealLegacyOfflineResetContract({rehearsal,directory:resetDir,ownerPrincipalId,
    approval:{...actor,mode:'reset-and-recreate-paused',sourceVersion:'0.11.0',approvalId:'isolated-probe',
      acceptsHistoricalLoss:true,acceptsDowntime:true,backupVerifiedByHost:true},
    evidence:{class:'independently-observed',observationId:'bounded-mcpjam-session',
      observedLegacyCursor:initial.cursor,observationDigest:bind.sourceIdentitySha256}});
  const wire={connectionId,serverId,request:async(method,params)=>rpc(method,params,name)};
  const recovered=await rehearsal.wrapConnection(wire).request('events/poll',{name,arguments:{},cursor:null,maxEvents:10});
  assert.deepEqual(recovered.events.map(eventDigest),[eventDigest(fresh)]);
  assert.equal((await reset.observeHistoricalReplay({...actor,eventId:historical.eventId})).additionalHostEffects,0);
  const wake={eventId:fresh.eventId,receiptId:'new-receipt',wakeId:'new-wake',triggerId,triggerVersion};
  const lookup=async req=>{
    const row=db.prepare("SELECT proof FROM effects WHERE receiptId=? AND generation='new'").get(req.receiptId);
    return row?{...JSON.parse(row.proof),outcome:'durable',state:'durable'}:{outcome:'absent'};
  };
  const dispatch={...actor,...wake,hostEffectContract:'idempotent-durable-receipt',
    assertLiveAuthority:async()=>({...actor,exclusive:true}),
    lookupHostReceipt:lookup,performHostEffect:async req=>{
      db.prepare('INSERT INTO effects VALUES(?,?,?,?,?)').run(req.receiptId,req.eventId,req.wakeId,'new',JSON.stringify(req));
    }};
  const result=await reset.dispatchScopedEffect(dispatch);
  assert.equal(result.additionalHostEffects,1);
  db.prepare('INSERT INTO checkpoint VALUES(?,?)').run(recovered.cursor,authorityEpoch);
  await rehearsal.acknowledgePersistedCheckpoint({connectionId,eventName:name,cursor:recovered.cursor});
  stage='cold-reopen';
  db.close();db=openDb();
  const cold=await rehearsalFor('open');
  const coldReset=await sealLegacyOfflineResetContract({rehearsal:cold,directory:resetDir,mode:'open',ownerPrincipalId});
  assert.equal((await coldReset.dispatchScopedEffect({...dispatch,performHostEffect:async()=>{throw Error('DUPLICATE_EFFECT');}})).additionalHostEffects,0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM effects WHERE generation='old'").get().n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM effects WHERE generation='new'").get().n,1);
  assert.equal((await cold.journalStatus()).cursor,recovered.cursor);
  assert.equal((await inspectLegacyJsonlStore(sourceDir,{declaredVersion:'0.11.0'})).sourceSnapshotSha256,bind.expectedSourceSnapshotSha256);
  assert.equal(cold.safeToResumeOrDeploy,false);
  assert.equal(coldReset.independentProviderCertified,false);
  stage='owner-scoped-inspection';
  const candidateDir=path.join(root,'paused-candidate');
  const candidate=await stageLegacyWatchesPaused({
    sourceDir,targetDir:candidateDir,declaredVersion:'0.11.0',
    expectedSourceSnapshotSha256:bind.expectedSourceSnapshotSha256,
    authorizeReset:async request=>({...request,approvalId:'isolated-probe-stage',
      acceptsHistoricalLoss:true,acceptsDowntime:true,backupVerifiedByHost:true}),
    authorizeWatch:async()=>({owner:{type:'owner',principal_id:ownerPrincipalId,tenant_id:tenantId},
      actor:{type:'agent',principal_id:ownerPrincipalId,tenant_id:tenantId}}),
  });
  assert.equal(candidate.safeToResumeOrDeploy,false);
  stage='owner-scoped-host-start';
  let scopedPrincipal=ownerPrincipalId,scopedTenant=tenantId;
  const inspection=await createEventIntelligence({dataDir:candidateDir,
    env:{TYPESAFE_API_KEY:'',RUNTIME_WAKE_TARGETS_JSON:'{}',TEMPORAL_TICK_MS:'100000',WAKE_RETRY_TICK_MS:'100000'},
    mcp:{list:()=>[]},
    runtime:{deliver:()=>{throw Error('PAUSED_WATCH_EFFECT');},
      resolveContext:()=>({owner:{type:'owner',principal_id:scopedPrincipal,tenant_id:scopedTenant},
        actor:{type:'agent',principal_id:scopedPrincipal,tenant_id:scopedTenant}}),
      control:()=>({action:'return',result:{ok:false,error:{code:'NO_MUTATIONS'}}})}});
  try{
    stage='owner-scoped-tool-check';
    const tool=inspection.toolCatalog.get('trigger_inspect');
    assert.ok(tool);
    const owned=await tool.execute({trigger_id:triggerId},{});
    stage='authorized-owner-inspect';
    assert.equal(owned.ok,true);
    stage='foreign-owner-inspect';
    scopedPrincipal='foreign-owner';
    assert.equal((await tool.execute({trigger_id:triggerId},{})).ok,false);
    stage='foreign-tenant-inspect';
    scopedPrincipal=ownerPrincipalId;scopedTenant='foreign-tenant';
    assert.equal((await tool.execute({trigger_id:triggerId},{})).ok,false);
    stage='paused-state-check';
    assert.equal((await inspection.host.store.getTriggerState(triggerId,triggerVersion)).status,'paused');
  }finally{await inspection.close();}
  stage='actual-process-restart';
  db.close();db=null;
  const child=spawnSync(process.execPath,[fileURLToPath(new URL('./external-recovery-mcpjam-cold.mjs',import.meta.url))],{
    input:JSON.stringify({root,token,actor,bind,journalParams,initialCursor:initial.cursor,wake,
      expectedCursor:recovered.cursor,connectionId,serverId,name}),
    encoding:'utf8',timeout:45000,maxBuffer:1024*1024,
  });
  // Child stderr is a fixed stage label only; never output input/raw data.
  if(child.status!==0)console.error('Cold process probe failed: '+(child.stderr||'').trim().slice(0,200));
  assert.equal(child.status,0);
  const coldEvidence=JSON.parse(child.stdout);
  assert.equal(coldEvidence.processRestartVerified,true);
  assert.equal(coldEvidence.staleCursorRefusedBeforeRpc,true);
  assert.equal(coldEvidence.remoteCheckpointReplayEmpty,true);
  assert.equal(coldEvidence.foreignActorRefused,true);
  assert.equal((await inspectLegacyJsonlStore(sourceDir,{declaredVersion:'0.11.0'})).sourceSnapshotSha256,bind.expectedSourceSnapshotSha256);
  console.log(JSON.stringify({schema:'ei.external-recovery-rehearsal.v1',provider:'MCPJam public demo',
    legacyVersion:pkg.version,remoteStableReplay:true,oldEffectCount:1,newEffectCount:1,
    durableCheckpointReopened:true,archiveUnchanged:true,offlineBackupVerified:true,ownerInspectIsolationVerified:true,...coldEvidence,safeToResumeOrDeploy:false,
    independentProviderCertified:false,limitations:['ephemeral replay window','local isolated host',
      'no operator-attested completeness','no live activation','test-only host receipt ledger']}));
}catch(error){
  // Never emit raw provider responses, cursor, auth token, assertion values,
  // or local store contents in public CI logs.
  console.error('External recovery probe refused at stage: '+stage+' ('+
    (error?.code==='ERR_ASSERTION'?'assertion':typeof error?.code==='string'&&/^[A-Z_]{1,80}$/.test(error.code)?error.code:error?.name==='TypeError'?'transport-or-type':'refusal')+')');
  process.exitCode=1;
}finally{
  if(old)await old.close().catch(()=>{});
  if(db)db.close();
  if(root)await rm(root,{recursive:true,force:true});
}
