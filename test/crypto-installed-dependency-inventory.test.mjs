import test from 'node:test';
import assert from 'node:assert/strict';
import {inventoryInstalledCrypto} from '../scripts/evidence/crypto-installed-dependency-inventory.mjs';
test('selected installed crypto dependency candidates match lock identities without executing package code',()=>{
  const report=inventoryInstalledCrypto();
  assert.equal(report.packages.length,10);
  assert.match(report.lockfileSha256,/^[a-f0-9]{64}$/);
  assert.equal(report.semanticAuditComplete,false);
  const byName=new Map(report.packages.map(x=>[x.name,x]));
  for(const name of ['pg','@modelcontextprotocol/core','@modelcontextprotocol/server']){
    assert.equal(byName.get(name).status,'installed-lock-version-matched');
    assert.equal(byName.get(name).devOnly,false);
  }
  for(const name of ['@modelcontextprotocol/client','jose','pkce-challenge']){
    assert.equal(byName.get(name).status,'installed-lock-version-matched');
    assert.equal(byName.get(name).devOnly,true);
  }
  const pg=byName.get('pg');
  assert.ok(pg.candidates.some(x=>x.path==='lib/crypto/sasl.js'&&x.categories.includes('inherited-auth-protocol')));
  assert.ok(pg.candidates.some(x=>x.path==='lib/crypto/utils-webcrypto.js'&&x.categories.includes('symmetric-or-kdf')));
  assert.ok(pg.candidates.some(x=>x.path==='lib/stream.js'&&x.categories.includes('inherited-native-module')));
  assert.ok(byName.get('jose').candidates.length>0);
  assert.ok(byName.get('pkce-challenge').candidates.length>0);
  for(const pkg of report.packages){
    for(const entry of pkg.candidates??[])assert.match(entry.sha256,/^[a-f0-9]{64}$/);
  }
  // CI evidence is paths, categories, versions and hashes only; no source or secrets.
  console.log('Selected installed crypto dependency evidence: '+JSON.stringify(report));
});
