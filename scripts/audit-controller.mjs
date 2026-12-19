#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { hostCommand } from './audit-controller/host-flow.mjs';
export { hostCommand };
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createTask,
  exportTaskDiff,
  listTasks,
  resolveDefaultStateDir,
  resumeTask,
  showTask,
} from './audit-controller/tasks.mjs';

export {
  createTask,
  exportTaskDiff,
  listTasks,
  resolveDefaultStateDir,
  resumeTask,
  showTask,
};

function printUsage() {
  console.log(
    [
      'Usage: node scripts/audit-controller.mjs <command> [options]',
      '',
      'Commands:',
      '  create       Freeze task contract and create isolated baseline replica',
      '  show         Show task state, phase, allowed actions, and snapshot IDs',
      '  resume       Resume an existing task by ID or (repo + goal + scope)',
      '  export-diff  Export deliverable diff excluding user baseline changes',
      '  continue     Apply --action <json-file> to the current phase and snapshot',
      '  report       Read the current checked outcome and evidence references',
      '  create --config <json-file>  Start managed audit and run preverification',
      '  list         List all tasks in state directory',
      '',
      'Common options:',
      '  --state-dir <dir>         Override state directory (or AGENT_BRIDGE_AUDIT_STATE_DIR)',
      '  --bridge-bin <path>       Native Runtime CLI for create --config',
      '  --full                    Include details in managed create / show / continue',
      '  --task-id <id>            Task ID for show / continue / report / resume / export-diff',
      '  --repo <dir>              Source Git repository path (default: .)',
      '  --title <text>            Human-readable title (does not alter task identity)',
      '  --goal <text>             Frozen task goal / requirement',
      '  --acceptance <text>       Acceptance criterion (repeatable)',
      '  --acceptance-version <n>  Acceptance criteria version (default: 1)',
      '  --read <path>             Authorized read path/glob (repeatable)',
      '  --write <path>            Authorized write path/glob (repeatable)',
      '  --no-recover-backup       Do not auto-restore from .bak on resume',
      '  -h, --help                Show this help',
    ].join('\n')
  );
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {
    command: command || 'help',
    stateDir: resolveDefaultStateDir(),
    repoDir: process.cwd(),
    taskId: null,
    title: '',
    goal: '',
    acceptance: [],
    acceptanceVersion: 1,
    readPaths: [],
    writePaths: [],
    recoverBackup: true,
    limits: {},
    roles: { implementer: {}, auditor: {} },
  };

  const takeValue = (flag, idx) => {
    if (idx + 1 >= rest.length) {
      throw new Error(`Missing value for ${flag}`);
    }
    return rest[idx + 1];
  };

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--config' || arg === '--action') {
      opts[arg.slice(2)] = JSON.parse(readFileSync(takeValue(arg, i++), 'utf8'));
    } else if (arg === '--state-dir') opts.stateDir = resolve(takeValue(arg, i++));
    else if (arg === '--bridge-bin' && command === 'create') opts.bridgeBin = takeValue(arg, i++);
    else if (arg === '--repo') opts.repoDir = resolve(takeValue(arg, i++));
    else if (arg === '--task-id') opts.taskId = takeValue(arg, i++);
    else if (arg === '--title') opts.title = takeValue(arg, i++);
    else if (arg === '--goal') opts.goal = takeValue(arg, i++);
    else if (arg === '--acceptance') opts.acceptance.push(takeValue(arg, i++));
    else if (arg === '--acceptance-version') opts.acceptanceVersion = Number(takeValue(arg, i++));
    else if (arg === '--read') opts.readPaths.push(takeValue(arg, i++));
    else if (arg === '--write') opts.writePaths.push(takeValue(arg, i++));
    else if (arg === '--no-recover-backup') opts.recoverBackup = false;
    else if (arg === '--full') opts.full = true;
    else if (arg === '--max-audit-rounds') opts.limits.maxAuditRounds = Number(takeValue(arg, i++));
    else if (arg === '--max-total-rounds') opts.limits.maxTotalRounds = Number(takeValue(arg, i++));
    else if (arg === '--max-fix-attempts')
      opts.limits.maxFixAttemptsPerRootCause = Number(takeValue(arg, i++));
    else if (arg === '--implementer-model') opts.roles.implementer.model = takeValue(arg, i++);
    else if (arg === '--auditor-model') opts.roles.auditor.model = takeValue(arg, i++);
    else if (arg === '--help' || arg === '-h') opts.command = 'help';
    else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

function compactHostView(result) {
  const { ok, command, taskId, phase, revision, snapshotId, allowedActions, activeRequestId,
    status, message, failure, proofMissing, decision, conflict, pendingItems, remaining, validation,
    evidenceRefs } = result;
  return {
    ok, command, taskId, phase, revision, snapshotId, allowedActions, activeRequestId,
    status, message, failure, proofMissing, decision: decision ?? conflict?.impact,
    pendingItems, remaining,
    validation: validation && {
      verdict: validation.verdict,
      denominator: validation.denominator,
      evidenceId: validation.evidenceId,
    },
    evidenceRefs: { patchFile: evidenceRefs.patchFile, validation: evidenceRefs.validation },
  };
}

export async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.command === 'help' || opts.command === '--help' || opts.command === '-h') {
    printUsage();
    return;
  }

  let result;
  if (['continue', 'report', 'show'].includes(opts.command) || (opts.command === 'create' && 'config' in opts)) {
    result = await hostCommand(opts);
    // Keep unmanaged baseline output and errors unchanged. Report explicitly requests detail.
    if (!opts.full && opts.command !== 'report' && result.ok && Array.isArray(result.allowedActions)) {
      result = compactHostView(result);
    }
  } else if (opts.command === 'create') {
    result = createTask(opts);
  } else if (opts.command === 'resume') {
    result = resumeTask(opts);
  } else if (opts.command === 'export-diff') {
    result = exportTaskDiff(opts);
  } else if (opts.command === 'list') {
    result = listTasks(opts);
  } else {
    throw new Error(`Unknown command: ${opts.command}`);
  }

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    await main();
  } catch (error) {
    console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
    process.exitCode = 1;
  }
}
