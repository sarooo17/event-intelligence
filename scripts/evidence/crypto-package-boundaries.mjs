import {execFileSync} from 'node:child_process';
import {inventoryCrypto} from './crypto-inventory.mjs';

// Package membership is not proof of reachability or cryptographic safety.
// Do not mark excluded fixture files as reviewed. Keep their exact candidate
// paths visible and distinguish the shipped conformance surface.
const validPath=p=>typeof p==='string'&&p.length>0&&p.length<=1024&&
  !p.startsWith('/')&&!p.includes('\\')&&p.split('/').every(x=>x&&x!=='.'&&x!=='..');
function counterpart(p){
  if(/\.d\.(?:ts|mts|cts)$/.test(p))return [];
  if(!/\.(?:ts|mts|cts)$/.test(p))return ['dist/'+p];
  const stem=p.replace(/\.(?:ts|mts|cts)$/,'');
  const ext=p.endsWith('.mts')?'mjs':p.endsWith('.cts')?'cjs':'js';
  const decl=p.endsWith('.mts')?'d.mts':p.endsWith('.cts')?'d.cts':'d.ts';
  return ['dist/'+stem+'.'+ext,'dist/'+stem+'.'+decl];
}
export function classifyPackageCryptoBoundaries(inventory,pack){
  if(!inventory?.reviewedCoverage||!Array.isArray(inventory.files)||
     !Array.isArray(pack?.files)||!pack.files.length||pack.files.length>10000)
    throw Error('Expected source-pinned inventory and package file manifest');
  const packed=new Set();
  for(const file of pack.files){
    if(!validPath(file.path)||packed.has(file.path))throw Error('Invalid or duplicate packed path');
    packed.add(file.path);
  }
  const exact=new Set(inventory.reviewedCoverage.annotatedFiles.filter(x=>x.status==='exact-note').map(x=>x.path));
  const dispositions=inventory.files.filter(f=>f.candidates.length>0).map(f=>{
    const shippedPaths=[f.path,...counterpart(f.path)].filter(p=>packed.has(p));
    const status=exact.has(f.path)?'exact-note':f.scope==='test-conformance'&&
      f.path.startsWith('test/')&&!shippedPaths.length?'unshipped-test-candidate':'needs-exact-note';
    return {path:f.path,blob:f.blob,scope:f.scope,shippedPaths,status};
  });
  const unreviewedShipped=dispositions.filter(d=>d.shippedPaths.length&&d.status!=='exact-note');
  // Explicit private evidence prototypes must remain outside npm until a
  // separately approved public contract and release qualify them.
  const privateEvidencePaths=[...packed].filter(p=>
    /^scripts\/evidence\/crypto-.*\.(?:mjs|js|ts)$/.test(p)||
    /^dist\/scripts\/evidence\/crypto-/.test(p));
  const packedTestPaths=[...packed].filter(p=>/^(?:test\/|dist\/test\/)/.test(p));
  return {schema:'ei.crypto-package-boundaries.v1',sourceCommit:inventory.sourceCommit,
    sourceTree:inventory.sourceTree,packageName:pack.name,packageVersion:pack.version,
    packedFiles:packed.size,candidates:dispositions.length,
    exactNotes:dispositions.filter(x=>x.status==='exact-note').length,
    unshippedTestCandidates:dispositions.filter(x=>x.status==='unshipped-test-candidate').length,
    unreviewedShipped,needsExactNote:dispositions.filter(x=>x.status==='needs-exact-note'),
    privateEvidencePaths,packedTestPaths,dispositions,semanticAuditComplete:false};
}
export function inspectPackageCryptoBoundaries({cwd=process.cwd()}={}){
  const inventory=inventoryCrypto({cwd});
  // npm dry-run does not execute lifecycle scripts or publish. The caller
  // must already have built the package in a clean checkout.
  const bytes=execFileSync('npm',['pack','--dry-run','--json','--ignore-scripts'],{
    cwd,encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024,
    env:{...process.env,npm_config_update_notifier:'false'},
  });
  const parsed=JSON.parse(bytes);
  if(!Array.isArray(parsed)||parsed.length!==1||
    parsed[0].name!=='mcp-event-intelligence')throw Error('Unexpected package manifest');
  return classifyPackageCryptoBoundaries(inventory,parsed[0]);
}
