import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {X509Certificate} from 'node:crypto';
import pg from 'pg';
import {PostgresEventStore} from '../../scripts/lib/postgres-event-store.mjs';

// Explicit isolated fixture only. No DATABASE_URL, deployment credentials,
// public network, production writes, or fallback to a configured endpoint.
assert.equal(process.env.EI_TLS_FIXTURE,'isolated-loopback');
assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED,'0');
const port=Number(process.env.EI_TLS_PORT);
assert.ok(Number.isInteger(port)&&port>1024&&port<=65535);
const password=process.env.EI_TLS_PASSWORD;
assert.match(password,/^[0-9a-f]{48}$/);
const ca=readFileSync(process.env.EI_TLS_CA);
const otherCA=readFileSync(process.env.EI_TLS_OTHER_CA);
const certificate=new X509Certificate(readFileSync(process.env.EI_TLS_CERT));
const pkg=JSON.parse(readFileSync(new URL('../../node_modules/pg/package.json',import.meta.url)));
assert.equal(pkg.version,'8.16.3');
const options={host:'127.0.0.1',port,user:'postgres',database:'ei_tls_fixture',password,
  connectionTimeoutMillis:5000,query_timeout:10000,
  ssl:{ca,rejectUnauthorized:true,servername:'ei-postgres.invalid',minVersion:'TLSv1.2'}};
const pool=()=>new pg.Pool({...options,max:2});
let db,stage='tls-positive';
async function inspect(connectionPool){
  const client=await connectionPool.connect();
  try{
    const socket=client.connection.stream;
    assert.equal(socket.encrypted,true);
    assert.equal(socket.authorized,true);
    assert.equal(socket.getPeerCertificate().fingerprint256,certificate.fingerprint256);
    const {rows:[session]}=await client.query(
      'SELECT ssl,version,cipher,bits FROM pg_stat_ssl WHERE pid=pg_backend_pid()');
    assert.equal(session.ssl,true);
    assert.ok(['TLSv1.2','TLSv1.3'].includes(session.version));
    assert.equal(session.version,socket.getProtocol());
    assert.equal(session.cipher,socket.getCipher().standardName);
    const {rows:[policy]}=await client.query(
      "SELECT (SELECT count(*) FROM pg_hba_file_rules WHERE type='hostssl' AND auth_method='scram-sha-256' AND error IS NULL)::int AS scram_rules, (SELECT count(*) FROM pg_hba_file_rules WHERE type='hostnossl' AND auth_method='reject' AND error IS NULL)::int AS reject_rules, (SELECT rolpassword LIKE 'SCRAM-SHA-256$%' FROM pg_authid WHERE rolname=current_user) AS scram_verifier");
    assert.equal(policy.scram_rules,1);
    assert.equal(policy.reject_rules,1);
    assert.equal(policy.scram_verifier,true);
    const {rows:[version]}=await client.query("SELECT current_setting('server_version') AS version");
    return {tlsVersion:session.version,cipher:session.cipher,bits:session.bits,
      serverVersion:version.version,peerFingerprint256:certificate.fingerprint256,
      scramPolicyVerified:true,plaintextRejectPolicyVerified:true};
  }finally{client.release();}
}
async function refuse(overrides,expectedCodes){
  const client=new pg.Client({...options,...overrides});
  let error;
  try{await client.connect();}
  catch(e){error=e;}
  finally{await client.end().catch(()=>{});}
  assert.ok(error,'negative connection unexpectedly succeeded');
  assert.ok(expectedCodes.includes(error.code),'unexpected negative control error class');
}
try{
  db=pool();
  const negotiated=await inspect(db);
  stage='store-over-verified-tls';
  const event={eventId:'isolated-event-1',name:'tls.fixture',timestamp:'2026-01-01T00:00:00.000Z',data:{fixture:true}};
  const open=()=>new PostgresEventStore({pool:db,scopeId:'tls-fixture',tablePrefix:'ei_tls_probe'});
  const first=open();await first.init();
  const inserted=await first.appendMcpOccurrence('isolated-provider',event,'isolated-subscription');
  assert.equal(inserted.accepted,true);
  await first.close();await db.end();db=null;
  db=pool();
  const reopened=await inspect(db);
  assert.equal(reopened.peerFingerprint256,negotiated.peerFingerprint256);
  const second=open();await second.init();
  const duplicate=await second.appendMcpOccurrence('isolated-provider',event,'isolated-subscription');
  assert.equal(duplicate.accepted,false);assert.equal(duplicate.sequence,inserted.sequence);
  assert.deepEqual(duplicate.event,inserted.event);
  await second.close();
  stage='wrong-ca';
  await refuse({ssl:{...options.ssl,ca:otherCA}},[
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','SELF_SIGNED_CERT_IN_CHAIN']);
  stage='wrong-hostname';
  await refuse({ssl:{...options.ssl,servername:'wrong-name.invalid'}},['ERR_TLS_CERT_ALTNAME_INVALID']);
  stage='plaintext';
  await refuse({ssl:false},['28000']);
  stage='wrong-password';
  await refuse({password:'incorrect-fixture-password'},['28P01']);
  console.log(JSON.stringify({schema:'ei.experimental.pg-transport-probe.v1',
    node:process.version,openssl:process.versions.openssl,pg:pkg.version,
    ...negotiated,storeWriteVerified:true,coldPoolReopenVerified:true,duplicateIdentityPreserved:true,
    wrongCARefused:true,wrongHostnameRefused:true,plaintextRefused:true,wrongPasswordRefused:true,
    hostOwnedTransport:true,productionCertified:false,postQuantumTransportClaim:false}));
}catch(error){
  console.error('Isolated PostgreSQL TLS probe refused at stage: '+stage+
    ' ('+(error?.code==='ERR_ASSERTION'?'assertion':'failure')+')');
  process.exitCode=1;
}finally{if(db)await db.end();}
