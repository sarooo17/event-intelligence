import {createHash} from 'node:crypto';
import {lstatSync,readdirSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {classifyCryptoCandidates} from './crypto-inventory.mjs';

// Selected lockfile-pinned packages only. No imports/execution of package code,
// network, environment credential values or production deployment inspection.
const selected=Object.freeze({
  '@modelcontextprotocol/server':'2.0.0',
  '@modelcontextprotocol/core':'2.0.0',
  '@modelcontextprotocol/client':'2.0.0',
  jose:'6.2.12',
  'pkce-challenge':'5.0.1',
  pg:'8.16.3',
  'pg-connection-string':'2.14.1',
  'pg-pool':'3.14.0',
  'pg-protocol':'1.16.1',
  'pg-cloudflare':'1.4.1',
});
const sha256=x=>createHash('sha256').update(x).digest('hex');
const readJson=p=>JSON.parse(readFileSync(p,'utf8'));
const extraRules=[
  ['inherited-native-module',/\b(?:require\(['"](?:node:)?(?:crypto|tls)['"]\)|from\s+['"](?:node:)?(?:crypto|tls)['"]|tls\.connect)/],
  ['inherited-auth-protocol',/\b(?:SCRAM-SHA-256(?:-PLUS)?|PKCE|code_challenge|code_verifier|JWS|JWT|SASL|sslmode|enableChannelBinding)\b/i],
];
function selectedCandidates(text){
  const found=classifyCryptoCandidates(text);
  for(const [category,rule] of extraRules){
    const lines=text.split(/\r?\n/).flatMap((line,index)=>rule.test(line)?[index+1]:[]);
    if(lines.length)found.push({category,lines});
  }
  return found;
}
export function inventoryInstalledCrypto({cwd=process.cwd()}={}){
  const lockBytes=readFileSync(path.join(cwd,'package-lock.json'));
  const lock=JSON.parse(lockBytes);
  const packages=[];
  for(const [name,reviewedVersion] of Object.entries(selected)){
    const record=lock.packages?.['node_modules/'+name];
    if(!record||typeof record.version!=='string'||typeof record.integrity!=='string')
      throw Error('Missing selected lockfile package: '+name);
    const root=path.join(cwd,'node_modules',name);
    let st;
    try{st=lstatSync(root);}catch(error){
      if(error.code==='ENOENT'&&record.optional===true){
        packages.push({name,version:record.version,optional:true,status:'optional-not-installed',
          reviewedVersionMatches:record.version===reviewedVersion});continue;
      }
      throw error;
    }
    if(!st.isDirectory()||st.isSymbolicLink())throw Error('Nonregular package directory: '+name);
    const manifest=readJson(path.join(root,'package.json'));
    if(manifest.name!==name||manifest.version!==record.version)throw Error('Installed/locked identity mismatch: '+name);
    const candidates=[];let files=0,bytes=0,visited=0;
    function walk(dir){
      for(const entry of readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
        if(++visited>4096)throw Error('Dependency inventory entry bound: '+name);
        const file=path.join(dir,entry.name);
        if(entry.isSymbolicLink())throw Error('Unexpected dependency symlink: '+name);
        if(entry.isDirectory()){
          if(entry.name!=='node_modules')walk(file);
          continue;
        }
        if(!entry.isFile()||!(/\.(?:js|mjs|cjs|ts)$/.test(entry.name))||/\.d\.ts$/.test(entry.name))continue;
        if(++files>1024)throw Error('Dependency inventory file bound: '+name);
        const size=lstatSync(file).size;
        if(size>4*1024*1024||bytes+size>32*1024*1024)throw Error('Dependency inventory byte bound: '+name);
        const content=readFileSync(file);bytes+=content.length;
        const text=new TextDecoder('utf-8',{fatal:true}).decode(content);
        const hits=selectedCandidates(text);
        if(hits.length)candidates.push({path:path.relative(root,file).split(path.sep).join('/'),
          sha256:sha256(content),categories:hits.map(x=>x.category).sort()});
      }
    }
    walk(root);
    packages.push({name,version:manifest.version,reviewedVersionMatches:manifest.version===reviewedVersion,
      status:'installed-lock-version-matched',devOnly:record.dev===true,optional:record.optional===true,
      lockIntegrity:record.integrity,filesScanned:files,bytesScanned:bytes,candidates});
  }
  return {schema:'ei.installed-crypto-dependency-candidates.v1',lockfileSha256:sha256(lockBytes),
    node:process.version,openssl:process.versions.openssl,packages,
    limitations:['selected installed package lexical discovery only','lock version and per-file hashes do not independently authenticate npm artifacts',
      'not a complete transitive review, proof of execution or production negotiation'],semanticAuditComplete:false};
}
