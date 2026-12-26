#!/usr/bin/env node
// Packaged 'recovery' subcommand for mcp-event-intelligence.
// Invoked from bin/mcp-event-intelligence.mjs when args[0] === 'recovery',
// before the HTTP service fallback used for unknown commands.
//
// Exit codes:
//   2  always for preflight/receipts/diagnose (a read-only inventory does
//      not clear a gate), for invalid arguments, for refusals, and for
//      discard without --yes.
//   0  only for successful 'candidate inspect', for 'candidate discard'
//      that removed an incomplete candidate or found it already absent,
//      and for 'recovery --help'.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  inspectLegacyJsonlStoreWithReceiptHistory,
  listLegacyWakeReceiptHistory,
} from '../scripts/lib/v011-jsonl-upgrade-preflight.mjs';
import { diagnoseUnsupportedLegacyStartup } from '../scripts/lib/v011-legacy-startup-disposition.mjs';
import {
  discardIncompleteLegacyStagingCandidate,
  inspectLegacyStagingCandidate,
} from '../scripts/lib/v011-staging-candidate.mjs';

export const USAGE = `Usage:
  mcp-event-intelligence recovery preflight --dir <store> --source-version 0.11.0 [--json]
  mcp-event-intelligence recovery receipts  --dir <store> --source-version 0.11.0 [--json]
  mcp-event-intelligence recovery diagnose  --dir <store> --source-version 0.11.0 [--json]
  mcp-event-intelligence recovery candidate inspect --target <dir> [--json]
  mcp-event-intelligence recovery candidate discard --target <dir> --expect-snapshot <sha256> --yes [--json]

Read-only except 'candidate discard', which removes only an incomplete candidate
created by EI staging and only with --yes. No command activates or resumes watches.`;

function parseOptions(args, allowed) {
  const out = { _: [], flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    if (!allowed.includes(arg)) return { error: 'unknown option ' + arg };
    if (arg === '--json' || arg === '--yes') {
      if (out.flags.has(arg)) return { error: 'duplicate option ' + arg };
      out.flags.add(arg);
      continue;
    }
    const value = args[i + 1];
    if (value === undefined || value.startsWith('--')) return { error: 'missing value for ' + arg };
    const key = arg.slice(2);
    if (key in out) return { error: 'duplicate option ' + arg };
    out[key] = value;
    i++;
  }
  if (out._.length) return { error: 'unexpected argument ' + out._[0] };
  return out;
}

function emit(io, json, value, text) {
  io.stdout(json ? JSON.stringify(value, null, 2) : (text ?? JSON.stringify(value, null, 2)));
}

function refusal(error) {
  return {
    schema: 'ei-recovery-cli.v1',
    status: 'refused',
    errorCode: error?.code ?? 'RECOVERY_COMMAND_FAILED',
    ...(error?.state ? { candidateState: error.state } : {}),
    migrationPerformed: false,
  };
}

export async function runRecoveryCli(argv, io = {
  stdout: line => console.log(line),
  stderr: line => console.error(line),
}) {
  const [command, ...rest] = argv;
  if (!command || command === '--help' || command === '-h') {
    io.stdout(USAGE);
    return command ? 0 : 2;
  }

  if (command === 'preflight' || command === 'receipts' || command === 'diagnose') {
    const opts = parseOptions(rest, ['--dir', '--source-version', '--json']);
    if (opts.error || !opts.dir || !opts['source-version']) {
      io.stderr(opts.error ?? 'missing --dir or --source-version');
      io.stderr(USAGE);
      return 2;
    }
    const json = opts.flags.has('--json');
    try {
      if (command === 'preflight') {
        const report = await inspectLegacyJsonlStoreWithReceiptHistory(opts.dir, {
          declaredVersion: opts['source-version'],
        });
        emit(io, json, report);
      } else if (command === 'receipts') {
        const report = await listLegacyWakeReceiptHistory(opts.dir, {
          declaredVersion: opts['source-version'],
        });
        emit(io, json, report);
      } else {
        const report = await diagnoseUnsupportedLegacyStartup({
          dataDir: opts.dir, declaredVersion: opts['source-version'],
        });
        emit(io, json, report);
      }
    } catch (error) {
      emit(io, true, refusal(error));
    }
    return 2;
  }

  if (command === 'candidate') {
    const [action, ...tail] = rest;
    if (action === 'inspect') {
      const opts = parseOptions(tail, ['--target', '--json']);
      if (opts.error || !opts.target) {
        io.stderr(opts.error ?? 'missing --target');
        return 2;
      }
      try {
        const report = await inspectLegacyStagingCandidate({ targetDir: opts.target });
        emit(io, opts.flags.has('--json'), report);
        return 0;
      } catch (error) {
        emit(io, true, refusal(error));
        return 2;
      }
    }
    if (action === 'discard') {
      const opts = parseOptions(tail, ['--target', '--expect-snapshot', '--yes', '--json']);
      if (opts.error || !opts.target || !opts['expect-snapshot']) {
        io.stderr(opts.error ?? 'missing --target or --expect-snapshot');
        return 2;
      }
      if (!opts.flags.has('--yes')) {
        try {
          const report = await inspectLegacyStagingCandidate({ targetDir: opts.target });
          emit(io, true, {
            schema: 'ei-recovery-cli.v1',
            status: 'refused',
            errorCode: 'EXPLICIT_YES_REQUIRED',
            candidateState: report.state,
            removed: false,
          });
        } catch (error) {
          emit(io, true, refusal(error));
        }
        return 2;
      }
      try {
        const result = await discardIncompleteLegacyStagingCandidate({
          targetDir: opts.target,
          expectedSourceSnapshotSha256: opts['expect-snapshot'],
        });
        emit(io, true, { schema: 'ei-recovery-cli.v1', status: 'ok', ...result });
        return 0;
      } catch (error) {
        emit(io, true, { ...refusal(error), removed: false });
        return 2;
      }
    }
    io.stderr('unknown candidate action');
    io.stderr(USAGE);
    return 2;
  }

  io.stderr('unknown recovery command: ' + command);
  io.stderr(USAGE);
  return 2;
}

const executedDirectly = process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (executedDirectly) {
  process.exitCode = await runRecoveryCli(process.argv.slice(2));
}
