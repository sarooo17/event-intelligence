/**
 * Run upstream Events discovery and poll scenarios against the localhost
 * EI provider fixture. Does not clone or modify the upstream repository.
 *
 * Required environment:
 *   MCP_CONFORMANCE_DIR  checkout of modelcontextprotocol/conformance PR 521
 *                        at 94f080b82311be8e777692c71651f2315d43498e, with
 *                        npm ci already completed so dist/index.js exists.
 *   MCP_EVENTS_SPEC_DIR  checkout of modelcontextprotocol/ext-events at
 *                        c77b84395eff0ae32f53b0516c2214fe276ed050.
 *
 * Writes a JSON report to --out (default docs/evidence/mcp-events-upstream-discovery-poll.json).
 * A non-zero suite exit is recorded. It is not rewritten into a pass.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { startMcpEventsBetaHttpFixture } from '../../conformance/mcp-events-beta-http-fixture.mjs';

const SUITE_HEAD = '94f080b82311be8e777692c71651f2315d43498e';
const SPEC_COMMIT = 'c77b84395eff0ae32f53b0516c2214fe276ed050';
const SPEC_BLOB = '276700c937537f57d16acb54dbd1c812770711f6';
const SPEC_RELATIVE = 'specification/beta/events/events.mdx';
const SCENARIOS = ['events-discovery', 'events-poll'];
const NOT_RUN = ['events-push', 'events-webhook', 'events-webhook-delivery'];

function argValue(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index === -1) return fallback;
  const value = process.argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function git(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`git ${args.join(' ')} failed: ${stderr || stdout}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

/** Record immutable source identity without depending on branches or parent history. */
export async function readEvidenceSourceIdentity(cwd) {
  const gitHead = await git(cwd, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const gitTree = await git(cwd, ['rev-parse', '--verify', `${gitHead}^{tree}`]);
  return { gitHead, gitTree };
}

async function assertPin(dir, expected, label) {
  const head = await git(dir, ['rev-parse', 'HEAD']);
  if (head !== expected) {
    throw new Error(`${label} HEAD is ${head}, expected ${expected}`);
  }
  return head;
}

function normalizeText(value) {
  return value.replace(/\s+/g, ' ').trim();
}

async function applicability(suiteDir, specDir) {
  const require = createRequire(path.join(suiteDir, 'package.json'));
  const YAML = require('yaml');
  const document = YAML.parse(
    await readFile(path.join(suiteDir, 'src/seps/sep-3415.yaml'), 'utf8'),
  );
  const specBytes = await readFile(path.join(specDir, SPEC_RELATIVE));
  const specText = normalizeText(specBytes.toString('utf8'));
  const blob = await git(specDir, ['rev-parse', `HEAD:${SPEC_RELATIVE}`]);
  const rows = [];
  for (const requirement of document.requirements ?? []) {
    const text = typeof requirement.text === 'string' ? requirement.text : '';
    rows.push({
      check: requirement.check,
      exactSpanInBetaSpec: text.length > 0 && specText.includes(normalizeText(text)),
      text,
    });
  }
  return {
    specBlob: blob,
    specBlobMatchesPin: blob === SPEC_BLOB,
    requirementCount: rows.filter((row) => row.check).length,
    exactSpanMatches: rows.filter((row) => row.check && row.exactSpanInBetaSpec).length,
    exactSpanMisses: rows
      .filter((row) => row.check && !row.exactSpanInBetaSpec)
      .map((row) => row.check),
    excludedWithoutCheckId: rows.filter((row) => !row.check).length,
    rows,
  };
}

function runSuite(suiteDir, url, scenario, outputDir) {
  const bin = path.join(suiteDir, 'dist/index.js');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [
      bin,
      'server',
      '--url',
      url,
      '--scenario',
      scenario,
      '--spec-version',
      '2026-07-28',
      '--force',
      '--output-dir',
      outputDir,
      '--timeout',
      '60000',
    ], {
      cwd: suiteDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      process.stderr.write(chunk);
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

async function findCheckFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await findCheckFiles(full));
    else if (entry.name === 'checks.json') files.push(full);
  }
  return files;
}

export async function findChecks(dir) {
  const files = await findCheckFiles(dir);
  if (files.length !== 1) return null;
  const [file] = files;
  return { path: file, checks: JSON.parse(await readFile(file, 'utf8')) };
}

/** Reserve a fresh output directory without deleting earlier or concurrent evidence. */
export async function prepareScenarioDir(dir) {
  await mkdir(dir, { recursive: true });
  return mkdtemp(path.join(dir, 'run-'));
}

function summarize(checks) {
  const rows = checks.map((check) => ({
    id: check.id,
    status: check.status,
    unverified:
      (check.status === 'FAILURE' || check.status === 'WARNING') &&
      (check.details?.untestable === true ||
        String(check.errorMessage ?? '').startsWith('Not testable:')),
    errorMessage: check.errorMessage ?? null,
  }));
  return {
    passed: rows.filter((row) => row.status === 'SUCCESS').length,
    failed: rows.filter((row) => row.status === 'FAILURE').length,
    warnings: rows.filter((row) => row.status === 'WARNING').length,
    skipped: rows.filter((row) => row.status === 'SKIPPED').length,
    unverified: rows.filter((row) => row.unverified).length,
    rows,
  };
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  await runEvidence();
}

async function runEvidence() {
const suiteDir = process.env.MCP_CONFORMANCE_DIR;
const specDir = process.env.MCP_EVENTS_SPEC_DIR;
if (!suiteDir || !specDir) {
  console.error('MCP_CONFORMANCE_DIR and MCP_EVENTS_SPEC_DIR are required');
  process.exit(1);
}

const outPath = path.resolve(
  argValue('--out', 'docs/evidence/mcp-events-upstream-discovery-poll.json'),
);
const scratch = path.resolve(
  argValue('--scratch', 'docs/evidence/mcp-events-upstream-discovery-poll-scratch'),
);

await assertPin(suiteDir, SUITE_HEAD, 'conformance suite');
await assertPin(specDir, SPEC_COMMIT, 'Events Beta specification');
const suitePackage = JSON.parse(
  await readFile(path.join(suiteDir, 'package.json'), 'utf8'),
);
const sdkPackage = JSON.parse(
  await readFile(
    path.join(
      process.cwd(),
      'node_modules/@modelcontextprotocol/server/package.json',
    ),
    'utf8',
  ),
);
const applicabilityReport = await applicability(suiteDir, specDir);
if (!applicabilityReport.specBlobMatchesPin) {
  throw new Error(
    `Beta specification blob is ${applicabilityReport.specBlob}, expected ${SPEC_BLOB}`,
  );
}

const sourceIdentity = await readEvidenceSourceIdentity(process.cwd());
const providerBytes = await readFile('src/mcpEvents/provider.ts');
const serverBytes = await readFile('src/mcpEvents/server.ts');
const profiles = [
  {
    id: 'unshimmed',
    mcpNameAdapter: false,
    note: 'SDK 2.0.0 does not apply Mcp-Name to events/*. No host adapter.',
  },
  {
    id: 'mcp-name-adapter',
    mcpNameAdapter: true,
    note: 'Host transport rejects a missing or mismatched Mcp-Name on named events methods before the SDK. EI core is unchanged.',
  },
];
const profileResults = [];
for (const profile of profiles) {
  const fixture = await startMcpEventsBetaHttpFixture({
    mcpNameAdapter: profile.mcpNameAdapter,
  });
  const scenarios = [];
  try {
    for (const scenario of SCENARIOS) {
      const outputDir = await prepareScenarioDir(path.join(scratch, profile.id, scenario));
      const run = await runSuite(suiteDir, fixture.url, scenario, outputDir);
      const found = await findChecks(outputDir);
      scenarios.push({
        scenario,
        command: [
          'node',
          'dist/index.js',
          'server',
          '--url',
          '<fixture-url>',
          '--scenario',
          scenario,
          '--spec-version',
          '2026-07-28',
          '--force',
          '--timeout',
          '60000',
        ].join(' '),
        exitCode: run.exitCode,
        summary: found ? summarize(found.checks) : null,
        checks: found?.checks ?? null,
      });
    }
  } finally {
    await fixture.close();
  }
  profileResults.push({
    ...profile,
    boundUrl: fixture.url,
    scenarios,
  });
}

const report = {
  kind: 'mcp-events-upstream-draft-suite-evidence',
  certification: false,
  nativePushWebhookServer: false,
  generatedAt: new Date().toISOString(),
  ei: {
    ...sourceIdentity,
    providerSha256: sha256(providerBytes),
    referenceServerSha256: sha256(serverBytes),
    mcpSdk: `${sdkPackage.name}@${sdkPackage.version}`,
  },
  upstreamSuite: {
    repository: 'https://github.com/modelcontextprotocol/conformance',
    pullRequest: 521,
    head: SUITE_HEAD,
    package: `${suitePackage.name}@${suitePackage.version}`,
    scenariosRun: SCENARIOS,
    scenariosNotRun: NOT_RUN,
    specVersionFlag: '2026-07-28',
    forceReason:
      'Extension scenarios return false from matchesSpecVersion for every --spec-version, including 2026-07-28. --force only bypasses that skip. The runner still uses the 2026-07-28 stateless wire.',
  },
  officialBeta: {
    repository: 'https://github.com/modelcontextprotocol/ext-events',
    commit: SPEC_COMMIT,
    blob: SPEC_BLOB,
    path: SPEC_RELATIVE,
    applicability: {
      declaredRequirements: applicabilityReport.requirementCount,
      exactSpanMatches: applicabilityReport.exactSpanMatches,
      exactSpanMisses: applicabilityReport.exactSpanMisses.filter(Boolean),
      excludedRowsWithoutCheckId: applicabilityReport.excludedWithoutCheckId,
      interpretation:
        'Exact-span misses are SEP table rows flattened into one sentence. The Beta mdx keeps the same cells in markdown tables (error codes, EventOccurrence fields, poll truncated result). This run did not rewrite the suite. Push and webhook rows were not executed.',
    },
  },
  fixture: {
    urlShape: 'http://127.0.0.1:<ephemeral>/',
    catalog: ['fixture.sample', 'fixture.other'],
    occurrenceLog:
      'empty until the first null-cursor poll; then one stale and three live fixture.sample occurrences are appended after that cursor',
    listPageSize: 1,
    profiles: profileResults.map((profile) => ({
      id: profile.id,
      mcpNameAdapter: profile.mcpNameAdapter,
      note: profile.note,
    })),
  },
  profiles: profileResults,
};

await mkdir(path.dirname(outPath), { recursive: true });
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
process.stdout.write(`wrote ${outPath}\n`);

const blocked = profileResults.some((profile) =>
  profile.scenarios.some((scenario) => scenario.summary === null),
);
if (blocked) process.exitCode = 2;
}
