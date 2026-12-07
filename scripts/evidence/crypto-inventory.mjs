import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {summarizeReviewedBoundaries} from './crypto-reviewed-coverage.mjs';

// Source discovery, not semantic analysis or certification. Include comments
// and strings deliberately, to catch indirect calls, aliases and CLI tools.
const RULES = Object.freeze([
  ['crypto-module', /\b(?:node:crypto|webcrypto|crypto-js|crypto\/(?:rand|sha256|sha512|hmac|ed25519|rsa|ecdsa|tls|x509|subtle)|cloudflare\/circl|noble\/(?:curves|hashes|post-quantum))\b/i],
  ['asymmetric-signature', /\b(?:ed25519|ed448|ecdsa|rsa(?:-pss)?|mldsa\d+|ml-dsa(?:-\d+)?|slh-dsa|dilithium|createSign|createVerify|signPostgresAuditArchiveWitness|signMcpOccurrenceArchiveWitness|getSignatureSuite)\b/i],
  ['key-handling', /\b(?:createPrivateKey|createPublicKey|generateKeyPair(?:Sync)?|KeyObject|privateKeyPem|trustedPublicKeyPem|kms|hsm|keyId)\b/i],
  ['mac', /\b(?:createHmac|hmac(?:-sha\d+)?|x-hub-signature-256|X-Event-Wake-Signature)\b/i],
  ['digest', /\b(?:sha256Hex|createHash|sha-?(?:1|224|256|384|512)|sha3(?:-\d+)?|blake[23]|md5|digest|hashtextextended)\b/i],
  ['symmetric-or-kdf', /\b(?:createCipheriv|createDecipheriv|encrypt|decrypt|aes(?:-\w+)?|chacha20|hkdf|pbkdf2|scrypt|argon2)\b/i],
  ['randomness', /\b(?:randomUUID|randomBytes|randomInt|getRandomValues|rand\.Reader|Math\.random)\b/],
  ['constant-time', /\b(?:timingSafeEqual|constantTimeEqual|ConstantTimeCompare)\b/],
  ['transport-or-auth', /\b(?:TLS|SSL|HTTPS|OAuth2?|Bearer|rejectUnauthorized|NODE_EXTRA_CA_CERTS|NODE_TLS_REJECT_UNAUTHORIZED|sslmode|PGSSLMODE|DATABASE_URL|POSTGRES_URL|SERVICE_AUTH_TOKEN)\b/i],
  ['tooling-or-provenance', /\b(?:openssl|ssh-keygen|cosign|sigstore|provenance|attestation|object.lock|sha256sum|shasum)\b/i],
  ['webcrypto', /\b(?:crypto\.subtle|subtle\.(?:sign|verify|digest|importKey|generateKey))\b/i],
]);

function scope(file) {
  if (/(?:^|\/)go\.(?:mod|sum)$/.test(file) ||
      file === 'package.json' || file === 'package-lock.json' ||
      /(?:^|\/)package(?:-lock)?\.json$/.test(file)) return 'dependency-manifest';
  if (/^\.github\/(?:workflows|actions)\//.test(file) || /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|railway[^/]*\.json|vercel\.json|server\.json)$/.test(file)) return 'infrastructure';
  if (/^(test\/|conformance\/)/.test(file) || /(?:^|\/)[^/]*\.test\.[^.]+$/.test(file)) return 'test-conformance';
  if (/^(examples\/|docs\/examples\/)/.test(file)) return 'example';
  if (/^scripts\/(?:evidence|validation)\//.test(file)) return 'operator-evidence-validation';
  return 'runtime-source';
}

export function classifyCryptoCandidates(text) {
  const categories = new Map();
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    for (const [id, pattern] of RULES) {
      if (!pattern.test(line)) continue;
      if (!categories.has(id)) categories.set(id, []);
      categories.get(id).push(index + 1);
    }
  }
  return [...categories].sort(([a],[b]) => a.localeCompare(b))
    .map(([category, lines]) => ({category, lines}));
}

function git(cwd, args, encoding) {
  return execFileSync('git', args, {
    cwd, encoding, maxBuffer: 64 * 1024 * 1024,
    env: {...process.env, GIT_NO_REPLACE_OBJECTS:'1'},
  });
}

function eligible(file) {
  return /(?:^|\/)(?:package(?:-lock)?\.json|go\.(?:mod|sum))$/.test(file) ||
    /(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|railway[^/]*\.json|vercel\.json|server\.json)$/.test(file) ||
    /^\.github\/(?:workflows|actions)\/.+\.ya?ml$/.test(file) ||
    /\.(?:mjs|cjs|js|ts|mts|cts|sh|py|sql|go)$/.test(file);
}

// Read immutable Git objects, never the dirty working tree or environment
// values. Record all scanned paths, including zero-hit files. Git supplies
// the commit/tree/blob identities. Report never includes source snippets.
export function inventoryCrypto({cwd = process.cwd(), revision = 'HEAD'} = {}) {
  const commit = git(cwd,['rev-parse','--verify','--end-of-options',revision+'^{commit}'],'utf8').trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw Error('Invalid source commit');
  const tree = git(cwd,['rev-parse',commit+'^{tree}'],'utf8').trim();
  const raw = git(cwd,['ls-tree','-r','-z',commit],'utf8');
  const files = [];
  const skipped = [];
  let reviewManifestBlob=null;
  for (const entry of raw.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode,type,blob] = entry.slice(0,tab).split(' ');
    const file = entry.slice(tab+1);
    if(file==='docs/evidence/crypto-reviewed-boundaries.json'){
      if(type!=='blob'||!['100644','100755'].includes(mode))throw Error('Invalid review manifest tree entry');
      reviewManifestBlob=blob;
    }
    if (!eligible(file)) continue;
    if (type !== 'blob' || !['100644','100755'].includes(mode)) {
      skipped.push({path:file,mode,reason:'non-regular-source'});
      continue;
    }
    const bytes = git(cwd,['cat-file','blob',blob]);
    const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    // Lockfiles are pinned as dependency evidence, not grepped as source:
    // matching package names cannot prove which transitive crypto is used.
    const candidates = /(?:^|\/)(?:package-lock\.json|go\.sum)$/.test(file)
      ? [] : classifyCryptoCandidates(text);
    files.push({path:file,blob,bytes:bytes.length,scope:scope(file),candidates});
  }
  files.sort((a,b)=>a.path.localeCompare(b.path));
  skipped.sort((a,b)=>a.path.localeCompare(b.path));
  let reviewedCoverage;
  if(reviewManifestBlob){
    const bytes=git(cwd,['cat-file','blob',reviewManifestBlob]);
    if(bytes.length>128*1024)throw Error('Reviewed manifest too large');
    const manifest=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    reviewedCoverage=summarizeReviewedBoundaries(files,manifest,reviewManifestBlob);
  }
  return {
    schema:'ei.crypto-inventory-candidates.v1',sourceCommit:commit,sourceTree:tree,
    limitations:[
      'lexical candidates including comments and false positives; not a semantic inventory',
      'transitive dependency and deployed host/TLS/KMS analysis require separate evidence',
      'no cryptographic security or post-quantum certification',
    ],
    scannedFiles:files.length,filesWithCandidates:files.filter(x=>x.candidates.length>0).length,
    skipped,files,...(reviewedCoverage?{reviewedCoverage}:{}),
  };
}

if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if (args.length!==2 || args[0]!=='--out' || !args[1]) throw Error('Usage: crypto-inventory.mjs --out FILE');
  const report=inventoryCrypto();
  if (!report.scannedFiles || report.skipped.length) throw Error('Source scan incomplete');
  writeFileSync(args[1],JSON.stringify(report,null,2)+'\n');
  console.log('Crypto inventory candidates: '+report.filesWithCandidates+' / '+report.scannedFiles+
    ' tracked files; commit '+report.sourceCommit);
  if(report.reviewedCoverage){
    console.log('Reviewed boundary coverage (not full audit): '+JSON.stringify(report.reviewedCoverage.byScope));
    const missing=new Set(report.reviewedCoverage.candidatePathsWithoutExactNote);
    for(const scope of Object.keys(report.reviewedCoverage.byScope)){
      const paths=report.files.filter(f=>f.scope===scope&&missing.has(f.path)).map(f=>f.path);
      if(paths.length)console.log('Crypto candidates needing notes ['+scope+']: '+JSON.stringify(paths));
    }
  }
}
