import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const execFileAsync = promisify(execFile);
const repoRoot = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

const EXPECTED_RUNTIME_SYMBOLS = Object.freeze({
  '.': Object.freeze([
    'ActivationEnvelopeSchema',
    'AuditChain',
    'EVENT_INTELLIGENCE_PROTOCOL',
    'PATTERN_AST_VERSION',
    'TriggerPlanInputSchema',
    'canonicalJson',
    'describeTriggerLanguage',
    'evaluatePatternV2',
    'parseTriggerPlanInput',
  ]),
  './host': Object.freeze([
    'PersistentEventStore',
    'createEventIntelligenceHost',
    'createMcpRegistryAdapter',
  ]),
  './host/recovery': Object.freeze([
    'LegacyJsonlPreflightError',
    'diagnoseUnsupportedLegacyStartup',
    'inspectLegacyJsonlStore',
    'stageLegacyWatchesPaused',
  ]),
  './provider': Object.freeze([
    'MCP_EVENTS_EXTENSION_ID',
    'McpEventsProvider',
    'createMcpEventsProvider',
  ]),
  './provider/erpnext': Object.freeze([
    'createErpNextEventsProvider',
  ]),
  './embedded': Object.freeze([
    'HOST_CONTRACT_VERSION',
    'createEventIntelligence',
    'negotiateHostContract',
    'toTriggerPlan',
  ]),
  './observability': Object.freeze([
    'EI_OBSERVABILITY_SCHEMA_VERSION',
    'createObservabilityEmitter',
    'createOpenTelemetrySink',
  ]),
  './conformance': Object.freeze([
    'HOST_CONFORMANCE_REPORT_SCHEMA',
    'runHostConformance',
  ]),
  './storage/postgres': Object.freeze([
    'POSTGRES_STORE_CAPABILITIES',
    'PostgresEventStore',
    'verifyAuditProofWindow',
  ]),
  './storage/postgres/archive': Object.freeze([
    'verifyMcpOccurrenceArchiveBundle',
    'writeMcpOccurrenceArchiveBundle',
  ]),
  './storage/postgres/restore': Object.freeze([
    'restoreMcpOccurrenceArchiveToIsolatedPostgres',
  ]),
  './storage/postgres/audit-archive': Object.freeze([
    'verifyPostgresAuditArchiveBundle',
    'writePostgresAuditArchiveBundle',
  ]),
  './diagnostics': Object.freeze([
    'diagnoseEmbeddedConfiguration',
    'diagnoseEnvironment',
    'formatDoctorReport',
  ]),
});

const FORBIDDEN_PACKED_PREFIXES = Object.freeze([
  'test/',
  '.github/',
  '.git/',
  'node_modules/',
  'src/',
  'examples/',
  'docs/',
  'coverage/',
  '.tmp/',
  'tmp/',
  'scratch/',
]);

const FORBIDDEN_PACKED_NAMES = Object.freeze([
  '.env',
  '.npmrc',
  '.DS_Store',
  'id_rsa',
  'credentials.json',
]);

let packedFixture;

function publicSpecifier(packageName, subpath) {
  return subpath === '.' ? packageName : `${packageName}/${subpath.slice(2)}`;
}

function isForbiddenPackedPath(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/');
  const base = path.posix.basename(normalized);
  if (FORBIDDEN_PACKED_NAMES.includes(base) || base.startsWith('.env.')) {
    return true;
  }
  if (normalized.endsWith('.log') || normalized.endsWith('.tmp')) {
    return true;
  }
  return FORBIDDEN_PACKED_PREFIXES.some((prefix) =>
    normalized === prefix.slice(0, -1) || normalized.startsWith(prefix)
  );
}

async function walkFiles(root, relative = '') {
  const files = [];
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relative ? `${relative}/${entry.name}` : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...await walkFiles(full, rel));
    } else if (entry.isFile()) {
      files.push(rel);
    } else {
      throw new Error(`Unexpected non-file in packed tree: ${rel}`);
    }
  }
  return files;
}

function declarationValueExportNames(declarationPath) {
  const program = ts.createProgram([declarationPath], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
    strict: true,
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(declarationPath);
  assert.ok(source, `TypeScript could not read declaration file ${declarationPath}`);
  const symbol = checker.getSymbolAtLocation(source);
  assert.ok(symbol, `TypeScript could not resolve module symbol for ${declarationPath}`);
  const values = [];
  for (const exported of checker.getExportsOfModule(symbol)) {
    const resolved = exported.flags & ts.SymbolFlags.Alias
      ? checker.getAliasedSymbol(exported)
      : exported;
    if (resolved.flags & ts.SymbolFlags.Value) {
      values.push(exported.getName());
    }
  }
  return values.sort();
}

async function ensureBuiltPackage() {
  try {
    await access(path.join(repoRoot, 'dist/src/intelligenceProtocol/index.js'));
  } catch {
    await execFileAsync('npm', ['run', 'build'], {
      cwd: repoRoot,
      maxBuffer: 16 * 1024 * 1024,
    });
  }
}

async function packAndInstall() {
  await ensureBuiltPackage();
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'ei-package-exports-smoke-'));
  try {
    assert.equal(
      path.resolve(workDir).startsWith(path.resolve(repoRoot) + path.sep),
      false,
      'packed consumer workspace must live outside the repository',
    );

    const packDir = path.join(workDir, 'pack');
    const extractDir = path.join(workDir, 'extract');
    const consumerDir = path.join(workDir, 'consumer');
    await mkdir(packDir);
    await mkdir(extractDir);
    await mkdir(consumerDir);

    const { stdout } = await execFileAsync('npm', [
      'pack', '--json', '--ignore-scripts', '--pack-destination', packDir,
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });
    const packed = JSON.parse(stdout);
    const filename = packed[0]?.filename;
    assert.ok(filename, 'npm pack did not return a tarball filename');
    const tarballPath = path.join(packDir, filename);

    await execFileAsync('tar', ['-xzf', tarballPath, '-C', extractDir]);
    const extractedPackageDir = path.join(extractDir, 'package');
    const packedFiles = await walkFiles(extractedPackageDir);
    const packedManifest = JSON.parse(
      await readFile(path.join(extractedPackageDir, 'package.json'), 'utf8'),
    );

    await writeFile(path.join(consumerDir, 'package.json'), JSON.stringify({
      name: 'ei-package-exports-smoke-consumer',
      private: true,
      type: 'module',
    }, null, 2));
    await execFileAsync('npm', [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--omit=dev',
      tarballPath,
    ], {
      cwd: consumerDir,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    });

    return {
      workDir,
      consumerDir,
      extractedPackageDir,
      packedFiles,
      packedManifest,
      installedPackageDir: path.join(consumerDir, 'node_modules', packedManifest.name),
    };
  } catch (error) {
    await rm(workDir, { recursive: true, force: true });
    throw error;
  }
}

async function importPackedExport(consumerDir, specifier) {
  const { stdout } = await execFileAsync(process.execPath, [
    '--input-type=module',
    '-e',
    `
      const specifier = ${JSON.stringify(specifier)};
      const resolved = import.meta.resolve(specifier);
      const ns = await import(specifier);
      process.stdout.write(JSON.stringify({
        resolved,
        keys: Object.keys(ns).sort(),
        types: Object.fromEntries(
          Object.keys(ns).sort().map((key) => [key, typeof ns[key]]),
        ),
      }));
    `,
  ], {
    cwd: consumerDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout);
}

test.before(async () => {
  packedFixture = await packAndInstall();
});

test.after(async () => {
  if (packedFixture?.workDir) {
    await rm(packedFixture.workDir, { recursive: true, force: true });
  }
});

test('packed tarball stays outside the repo and excludes stray development files', async () => {
  const { packedFiles, packedManifest } = packedFixture;
  const repoManifest = JSON.parse(await readFile(path.join(repoRoot, 'package.json'), 'utf8'));

  assert.equal(packedManifest.name, repoManifest.name);
  assert.equal(packedManifest.version, repoManifest.version);
  assert.deepEqual(packedManifest.exports, repoManifest.exports);
  assert.deepEqual(packedManifest.bin, repoManifest.bin);

  const leaked = packedFiles.filter(isForbiddenPackedPath);
  assert.deepEqual(leaked, [], `tarball leaked development or secret files: ${leaked.join(', ')}`);

  for (const required of [
    'package.json',
    'bin/mcp-event-intelligence.mjs',
    'dist/src/intelligenceProtocol/index.js',
    'dist/src/intelligenceProtocol/index.d.ts',
  ]) {
    assert.ok(packedFiles.includes(required), `packed tarball missing ${required}`);
  }
});

test('every public export imports from the packed package and matches its declarations', async () => {
  const { consumerDir, extractedPackageDir, packedFiles, packedManifest } = packedFixture;
  const exportEntries = Object.entries(packedManifest.exports ?? {});
  assert.ok(exportEntries.length > 0, 'packed package.json must declare public exports');
  assert.deepEqual(
    Object.keys(EXPECTED_RUNTIME_SYMBOLS).sort(),
    exportEntries.map(([subpath]) => subpath).sort(),
    'smoke test expected-symbol map must stay aligned with package.json exports',
  );

  for (const [subpath, mapping] of exportEntries) {
    assert.equal(typeof mapping, 'object', `${subpath} export mapping must be an object`);
    assert.equal(typeof mapping.import, 'string', `${subpath} missing import target`);
    assert.equal(typeof mapping.types, 'string', `${subpath} missing types target`);

    const importRel = mapping.import.replace(/^\.\//, '');
    const typesRel = mapping.types.replace(/^\.\//, '');
    assert.ok(packedFiles.includes(importRel), `${subpath} import target ${mapping.import} missing from tarball`);
    assert.ok(packedFiles.includes(typesRel), `${subpath} types target ${mapping.types} missing from tarball`);
    assert.match(typesRel, /\.d\.(ts|mts)$/, `${subpath} types target must be a declaration file`);

    const specifier = publicSpecifier(packedManifest.name, subpath);
    const imported = await importPackedExport(consumerDir, specifier);
    const resolvedPath = fileURLToPath(imported.resolved);
    assert.equal(
      resolvedPath.startsWith(packedFixture.installedPackageDir + path.sep) ||
        resolvedPath === packedFixture.installedPackageDir,
      true,
      `${specifier} resolved outside the packed install: ${resolvedPath}`,
    );
    assert.equal(
      resolvedPath.startsWith(repoRoot + path.sep),
      false,
      `${specifier} resolved back into the source checkout`,
    );

    for (const symbol of EXPECTED_RUNTIME_SYMBOLS[subpath]) {
      assert.ok(
        imported.keys.includes(symbol),
        `${specifier} is missing expected runtime symbol ${symbol}`,
      );
      assert.notEqual(
        imported.types[symbol],
        'undefined',
        `${specifier} exported ${symbol} as undefined`,
      );
    }

    const declarationPath = path.join(extractedPackageDir, typesRel);
    const declaredValues = declarationValueExportNames(declarationPath);
    assert.deepEqual(
      imported.keys,
      declaredValues,
      `${specifier} runtime exports do not match declaration value exports in ${typesRel}`,
    );
  }
});

test('every packed bin entry runs --version and --help from the installed package', async () => {
  const { consumerDir, packedManifest } = packedFixture;
  const binEntries = Object.entries(packedManifest.bin ?? {});
  assert.ok(binEntries.length > 0, 'packed package.json must declare bin entries');

  for (const [binName, binTarget] of binEntries) {
    assert.equal(typeof binTarget, 'string', `${binName} bin target must be a string`);
    const installedBin = path.join(consumerDir, 'node_modules', '.bin', binName);
    await access(installedBin);

    const version = await execFileAsync(installedBin, ['--version'], {
      cwd: consumerDir,
      encoding: 'utf8',
    });
    assert.equal(version.stdout.trim(), packedManifest.version);
    assert.equal(version.stderr, '');

    const help = await execFileAsync(installedBin, ['--help'], {
      cwd: consumerDir,
      encoding: 'utf8',
    });
    assert.match(help.stdout, /MCP Event Intelligence/i);
    assert.match(help.stdout, /standard MCP stdio control plane/i);
    assert.equal(help.stderr, '');
  }
});
