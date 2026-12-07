import assert from 'node:assert/strict';
import {createHash,createPublicKey,generateKeyPairSync,randomUUID,sign} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {signExperimentalEvidence} from '../../scripts/evidence/crypto-envelope-v2.mjs';
import {verifyAuthorityAnchoredHistoricalEvidence} from '../../scripts/evidence/crypto-pinned-history.mjs';

// One opt-in RFC 3161 request over synthetic evidence. No operational
// secrets, customer data, runtime integration or automatic trust rotation.
// Pin provider-published certificate FILE hashes reviewed 2026-12-07:
// https://www.freetsa.org/index_en.php . A changed certificate must refuse.
const ROOT='2151b61137ffa86bf664691ba67e7da0b19f98c758e3d228d5d8ebf27e044438';
const LEAF='8bfb0305bb64e2571ca507552ef3245cb1c2fee8728e0ff8689225081ea13467';
const host='https://freetsa.org';
const encode=x=>Buffer.from(JSON.stringify(x));
const digest=x=>createHash('sha384').update(x).digest('hex');
const sha256=x=>createHash('sha256').update(x).digest('hex');
const dir=mkdtempSync(path.join(tmpdir(),'ei-rfc3161-'));
const file=name=>path.join(dir,name);
const save=(name,bytes)=>writeFileSync(file(name),bytes,{flag:'wx',mode:0o600});
const read=name=>readFileSync(file(name));
const run=(exe,args,expected=true)=>{
  const result=spawnSync(exe,args,{cwd:dir,encoding:'utf8',timeout:30000,maxBuffer:1024*1024,
    env:{...process.env,LC_ALL:'C'}});
  if(result.error||result.signal||result.status===null)throw Error('SUBPROCESS_FAILED');
  if(expected)assert.equal(result.status,0,'command failed: '+exe+' '+args[0]);
  else assert.notEqual(result.status,0,'negative control unexpectedly passed');
  return result.stdout;
};
const openssl=(...args)=>run('openssl',args);
const fetchFile=(name,url,extra=[])=>run('curl',['--fail','--silent','--show-error',
  '--proto','=https','--tlsv1.2','--connect-timeout','10','--max-time','20',
  '--max-filesize','131072','--output',file(name),...extra,url]);
let stage='local-evidence';
try{
  const key=id=>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    return {keyId:id,algorithm:'Ed25519',
      publicKeyPem:publicKey.export({format:'pem',type:'spki'}).toString(),
      privateKeyPem:privateKey.export({format:'pem',type:'pkcs8'}).toString()};
  };
  const signer=key('isolated-evidence'),authority=key('isolated-policy-authority');
  const purpose='audit-archive',scopeId='synthetic-rfc3161-probe';
  const payload=encode({schema:'ei.test.synthetic-archive.v1',challenge:randomUUID()});
  const checkpoint=encode({schema:'ei.test.synthetic-checkpoint.v1',position:1});
  const {privateKeyPem,...publicSigner}=signer;
  const policy={purpose,scopeId,requiredSigners:[publicSigner]};
  const envelope=signExperimentalEvidence({payload,checkpoint,policy,
    signers:[{keyId:signer.keyId,privateKeyPem}]});
  const row={schema:'ei.experimental.policy-revision.v1',purpose,scopeId,revision:1,sequence:1,
    previousDigest:null,keys:[{...publicSigner,status:'active'}]};
  const historyBytes=encode([row]);
  const observationBytes=encode({schema:'ei.experimental.evidence-observation.v1',purpose,scopeId,
    policyRevision:1,policyDigest:digest(encode(row)),sequence:2,envelopeDigest:digest(envelope),
    checkpointDigest:digest(checkpoint)});
  const transcript={schema:'ei.experimental.history-authority-anchor.v1',purpose,scopeId,
    authorityKeyId:authority.keyId,authorityAlgorithm:authority.algorithm,
    authorityFingerprint:digest(createPublicKey(authority.publicKeyPem).export({format:'der',type:'spki'})),
    headDigest:digest(encode(row)),headRevision:1,asOfSequence:3,observationDigest:digest(observationBytes)};
  const anchorBytes=encode({...transcript,signature:sign(null,encode(transcript),authority.privateKeyPem).toString('base64')});
  const authorityPolicy={purpose,scopeId,keyId:authority.keyId,algorithm:authority.algorithm,
    publicKeyPem:authority.publicKeyPem,expectedAnchorDigest:digest(anchorBytes),minimumSequence:3};
  const input={historyBytes,anchorBytes,authorityPolicy,observationBytes,envelope,payload,checkpoint};
  assert.equal(verifyAuthorityAnchoredHistoricalEvidence(input).verified,true);
  for(const [name,bytes] of Object.entries({'anchor.json':anchorBytes,'history.json':historyBytes,
    'observation.json':observationBytes,'envelope.json':envelope,'payload.json':payload,
    'checkpoint.json':checkpoint,'authority-policy.json':encode(authorityPolicy)}))save(name,bytes);

  stage='pinned-certificates';
  fetchFile('ca.pem',host+'/files/cacert.pem');
  fetchFile('tsa.pem',host+'/files/tsa.crt');
  assert.equal(sha256(read('ca.pem')),ROOT);
  assert.equal(sha256(read('tsa.pem')),LEAF);
  stage='external-timestamp';
  // Default openssl query includes a fresh nonce. Only the SHA-384
  // imprint and request metadata are sent, never the archive or key.
  openssl('ts','-query','-data','anchor.json','-sha384','-cert','-out','request.tsq');
  fetchFile('response.tsr',host+'/tsr',['-H','Content-Type: application/timestamp-query',
    '-H','Accept: application/timestamp-reply','--data-binary','@'+file('request.tsq')]);
  assert.ok(read('response.tsr').length>0&&read('response.tsr').length<=131072);
  stage='offline-verification';
  // OpenSSL ts 3.0 accepts explicit CAfile/CApath, not the generic
  // verify command's -no-CApath/-no-CAstore switches. Independently
  // validate the exact pinned leaf against ONLY the pinned root using
  // verify -trusted (no default CA lookup); then identify the actual CMS
  // signer below. A system trust root cannot substitute for either pin.
  mkdirSync(file('empty-ca-dir'),{mode:0o700});
  openssl('verify','-trusted','ca.pem','-purpose','timestampsign','tsa.pem');
  const chain=['-CAfile','ca.pem','-CApath','empty-ca-dir','-untrusted','tsa.pem'];
  openssl('ts','-verify','-queryfile','request.tsq','-in','response.tsr',...chain);
  openssl('ts','-verify','-data','anchor.json','-in','response.tsr',...chain);
  // Identify the actual CMS signer, not merely a certificate included
  // in the token. ts -verify above is the trust/nonce/imprint check.
  openssl('ts','-reply','-in','response.tsr','-token_out','-out','token.der');
  openssl('cms','-verify','-inform','DER','-in','token.der','-noverify',
    '-signer','actual-signer.pem','-out','tst.der');
  openssl('x509','-in','actual-signer.pem','-outform','DER','-out','actual-signer.der');
  openssl('x509','-in','tsa.pem','-outform','DER','-out','pinned-signer.der');
  assert.deepEqual(read('actual-signer.der'),read('pinned-signer.der'));
  stage='negative-controls';
  save('tampered.json',Buffer.concat([anchorBytes,Buffer.from(' ')]));
  run('openssl',['ts','-verify','-data','tampered.json','-in','response.tsr',...chain],false);
  // Fresh request for identical data has a different nonce; original
  // token must not be accepted as the response to that request.
  openssl('ts','-query','-data','anchor.json','-sha384','-cert','-out','other-request.tsq');
  assert.notDeepEqual(read('other-request.tsq'),read('request.tsq'));
  run('openssl',['ts','-verify','-queryfile','other-request.tsq','-in','response.tsr',...chain],false);
  const tampered=JSON.parse(anchorBytes);tampered.asOfSequence=4;
  assert.equal(verifyAuthorityAnchoredHistoricalEvidence({...input,anchorBytes:encode(tampered)}).verified,false);
  // Timestamp presence is not policy freshness, authorization, certificate
  // revocation evidence, a qualified timestamp or PQ protection of the TSA.
  stage='verified-token-time';
  const text=openssl('ts','-reply','-in','response.tsr','-text');
  const time=text.split('\n').find(l=>l.startsWith('Time stamp: '));
  assert.ok(time,'verified token must contain genTime');
  const evidence={schema:'ei.experimental.rfc3161-probe.v1',provider:'FreeTSA',
    openssl:openssl('version').trim(),verifiedTokenTime:time.slice('Time stamp: '.length),
    imprint:'SHA-384',queryNonceMatched:true,exactAnchorVerified:true,pinnedSignerVerified:true,
    alteredAnchorRefused:true,otherNonceRefused:true,localHistoryVerified:true,
    rootFileSha256:ROOT,leafFileSha256:LEAF,anchorSha384:digest(anchorBytes),
    tokenSha384:digest(read('response.tsr')),qualifiedTimestamp:false,productionCertified:false,
    authorizedToSignOrReplay:false,limitations:['synthetic evidence only','local policy authority',
      'no independent policy freshness or revocation proof','no durable external anti-rollback store',
      'TSA certificate chain is classical','best-effort external service']};
  const out=process.env.EI_TSA_EVIDENCE_OUT;
  if(out){
    const target=path.resolve(out);mkdirSync(target,{recursive:false,mode:0o700});
    for(const name of ['anchor.json','history.json','observation.json','envelope.json','payload.json',
      'checkpoint.json','authority-policy.json','ca.pem','tsa.pem','request.tsq','response.tsr']){
      copyFileSync(file(name),path.join(target,name));
    }
    writeFileSync(path.join(target,'evidence.json'),JSON.stringify(evidence,null,2)+'\n');
  }
  console.log(JSON.stringify(evidence));
}catch(error){
  console.error('Bounded RFC3161 probe refused at stage: '+stage+' ('+
    (error?.code==='ERR_ASSERTION'?'assertion':'failure')+')');
  process.exitCode=1;
}finally{rmSync(dir,{recursive:true,force:true});}
