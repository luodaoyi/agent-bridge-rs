#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = join(ROOT_DIR, 'scripts', 'audit-controller.mjs');

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function runCli(args, { expectError = false } = {}) {
  try {
    const out = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
    });
    return { status: 0, json: JSON.parse(out) };
  } catch (error) {
    if (!expectError) {
      throw error;
    }
    const raw = (error.stdout || error.stderr || '').toString().trim();
    return { status: error.status ?? 1, json: JSON.parse(raw) };
  }
}

function runCliAsync(args) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolvePromise({
        status: code ?? 1,
        stdout,
        stderr,
        json: stdout.trim() ? JSON.parse(stdout) : null,
      });
    });
  });
}

function setupTempGitRepo(baseDir) {
  const repoDir = join(baseDir, 'repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  git(repoDir, ['init', '--quiet']);
  git(repoDir, ['config', 'user.name', 'Test User']);
  git(repoDir, ['config', 'user.email', 'test@example.com']);

  writeFileSync(join(repoDir, 'src', 'staged.txt'), 'base-staged\n', 'utf8');
  writeFileSync(join(repoDir, 'src', 'unstaged.txt'), 'base-unstaged\n', 'utf8');
  writeFileSync(join(repoDir, 'unauthorized.txt'), 'outside-scope\n', 'utf8');
  git(repoDir, ['add', '-A']);
  git(repoDir, ['commit', '--quiet', '-m', 'init']);

  // Prepare staged, unstaged, untracked, and credential files
  writeFileSync(join(repoDir, 'src', 'staged.txt'), 'user-staged-edit\n', 'utf8');
  git(repoDir, ['add', 'src/staged.txt']);

  writeFileSync(join(repoDir, 'src', 'unstaged.txt'), 'user-unstaged-edit\n', 'utf8');
  writeFileSync(join(repoDir, 'src', 'untracked.txt'), 'user-untracked-file\n', 'utf8');
  writeFileSync(join(repoDir, '.env'), 'SECRET_TOKEN=do-not-copy\n', 'utf8');

  return repoDir;
}

test('baseline replica includes staged/unstaged/untracked authorized files and export-diff excludes user edits while preserving source repo', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-m1-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    const stateDir = join(sandbox, 'state');

    const statusBefore = git(repoDir, ['status', '--porcelain=v1', '-uall']);
    const stagedDiffBefore = git(repoDir, ['diff', '--cached']);

    const created = runCli([
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--title',
      'M1 Baseline Test',
      '--goal',
      'Fix staged file without leaking user edits',
      '--acceptance',
      'Deliverable diff excludes baseline user edits',
      '--acceptance-version',
      '1',
      '--read',
      'src/**',
      '--write',
      'src/**',
    ]);

    assert.equal(created.json.ok, true);
    assert.equal(created.json.reused, false);
    assert.ok(created.json.taskId.startsWith('task-'));
    assert.ok(created.json.baselineSnapshotId.startsWith('snap-'));
    assert.equal(created.json.snapshotId, created.json.baselineSnapshotId);
    assert.equal(created.json.activeRequestId, null);
    assert.deepEqual(created.json.sessions, {
      implementerSessionId: null,
      auditorSessionId: null,
    });

    const replicaDir = created.json.task.replicaDir;
    assert.equal(readFileSync(join(replicaDir, 'src', 'staged.txt'), 'utf8'), 'user-staged-edit\n');
    assert.equal(
      readFileSync(join(replicaDir, 'src', 'unstaged.txt'), 'utf8'),
      'user-unstaged-edit\n'
    );
    assert.equal(
      readFileSync(join(replicaDir, 'src', 'untracked.txt'), 'utf8'),
      'user-untracked-file\n'
    );
    assert.equal(existsSync(join(replicaDir, 'unauthorized.txt')), false);
    assert.equal(existsSync(join(replicaDir, '.env')), false);

    // Modify inside replica only
    writeFileSync(
      join(replicaDir, 'src', 'staged.txt'),
      'user-staged-edit\ncontroller-fix\n',
      'utf8'
    );
    writeFileSync(join(replicaDir, 'src', 'added-by-task.txt'), 'new-task-file\n', 'utf8');

    const exported = runCli([
      'export-diff',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);

    assert.equal(exported.json.ok, true);
    assert.equal(exported.json.hasConflicts, false);
    assert.equal(exported.json.hasOutOfScope, false);
    assert.equal(exported.json.safeToApply, true);
    assert.notEqual(exported.json.snapshotId, created.json.baselineSnapshotId);

    const changedPaths = exported.json.changedFiles.map((f) => f.path).sort();
    assert.deepEqual(changedPaths, ['src/added-by-task.txt', 'src/staged.txt']);
    assert.match(exported.json.patch, /\+controller-fix/);
    assert.doesNotMatch(exported.json.patch, /user-unstaged-edit/);
    assert.doesNotMatch(exported.json.patch, /user-untracked-file/);

    // Source working tree and index must remain completely unchanged
    assert.equal(git(repoDir, ['status', '--porcelain=v1', '-uall']), statusBefore);
    assert.equal(git(repoDir, ['diff', '--cached']), stagedDiffBefore);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('concurrent create creates only one task, title change/resume returns original task, and corrupted/interrupted writes never zero out', async () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-conc-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    const stateDir = join(sandbox, 'state');

    const commonArgs = [
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--goal',
      'Verify concurrency and recovery',
      '--read',
      'src/**',
      '--write',
      'src/**',
    ];

    const [resA, resB] = await Promise.all([
      runCliAsync([...commonArgs, '--title', 'Concurrent A']),
      runCliAsync([...commonArgs, '--title', 'Concurrent B']),
    ]);

    assert.equal(resA.status, 0);
    assert.equal(resB.status, 0);
    assert.equal(resA.json.ok, true);
    assert.equal(resB.json.ok, true);
    assert.equal(resA.json.taskId, resB.json.taskId);
    assert.notEqual(resA.json.reused, resB.json.reused);

    const listed = runCli(['list', '--state-dir', stateDir]);
    assert.equal(listed.json.tasks.length, 1);

    // Changing title on create/resume returns the same taskId
    const renamed = runCli([
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--title',
      'Completely Different Title',
      '--goal',
      'Verify concurrency and recovery',
      '--read',
      'src/**',
      '--write',
      'src/**',
    ]);
    assert.equal(renamed.json.ok, true);
    assert.equal(renamed.json.reused, true);
    assert.equal(renamed.json.taskId, resA.json.taskId);

    // Simulate interrupted write (corrupted task.json + leftover intent.json) while .bak exists
    const taskDir = join(stateDir, 'tasks', resA.json.taskId);
    const taskFile = join(taskDir, 'task.json');
    const intentFile = join(taskDir, 'intent.json');
    writeFileSync(intentFile, JSON.stringify({ action: 'update', startedAt: '2026-12-18T00:00:00Z' }));
    writeFileSync(taskFile, '{"schemaVersion":1,"taskId":', 'utf8');

    const shownCorrupt = runCli(
      ['show', '--state-dir', stateDir, '--task-id', resA.json.taskId],
      { expectError: true }
    );
    assert.equal(shownCorrupt.status, 1);
    assert.equal(shownCorrupt.json.ok, false);
    assert.equal(shownCorrupt.json.errorCode, 'CORRUPTED_STATE');
    assert.equal(shownCorrupt.json.recoverable, true);

    // Attempting create while corrupted must fail closed and not zero out
    const createBlocked = runCli(
      [...commonArgs, '--title', 'Try Reset'],
      { expectError: true }
    );
    assert.equal(createBlocked.status, 1);
    assert.equal(createBlocked.json.errorCode, 'CORRUPTED_STATE');

    // Resume recovers from .bak and preserves .corrupt.* evidence
    const resumed = runCli([
      'resume',
      '--state-dir',
      stateDir,
      '--task-id',
      resA.json.taskId,
      '--title',
      'Recovered Title',
    ]);
    assert.equal(resumed.json.ok, true);
    assert.equal(resumed.json.taskId, resA.json.taskId);
    assert.equal(resumed.json.recoveredFromBackup, true);
    assert.ok(resumed.json.pendingIntent);
    assert.ok(readdirSync(taskDir).some((name) => name.startsWith('task.json.corrupt.')));
    // intent.json is cleared after successful resume
    const showAfterResume = runCli([
      'show',
      '--state-dir',
      stateDir,
      '--task-id',
      resA.json.taskId,
    ]);
    assert.equal(showAfterResume.json.recoveryNeeded, false);
    assert.equal(showAfterResume.json.pendingIntent, null);

    // If both primary and .bak are corrupted, fail closed without zeroing out
    writeFileSync(taskFile, '{broken', 'utf8');
    writeFileSync(`${taskFile}.bak`, '{also-broken', 'utf8');
    const unrecoverable = runCli(
      ['resume', '--state-dir', stateDir, '--task-id', resA.json.taskId],
      { expectError: true }
    );
    assert.equal(unrecoverable.status, 1);
    assert.equal(unrecoverable.json.ok, false);
    assert.equal(unrecoverable.json.errorCode, 'CORRUPTED_STATE');
    assert.equal(unrecoverable.json.recoverable, false);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('concurrent user modification in source repo preserves both contents and refuses overwrite on export-diff', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-conflict-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    const stateDir = join(sandbox, 'state');

    const created = runCli([
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--title',
      'Conflict Preservation Test',
      '--goal',
      'Detect concurrent user changes',
      '--read',
      'src/**',
      '--write',
      'src/**',
    ]);

    const replicaDir = created.json.task.replicaDir;
    const replicaTarget = join(replicaDir, 'src', 'unstaged.txt');
    const sourceTarget = join(repoDir, 'src', 'unstaged.txt');

    // Replica modifies file
    writeFileSync(replicaTarget, 'replica-concurrent-change\n', 'utf8');
    // User modifies same source file concurrently
    writeFileSync(sourceTarget, 'user-concurrent-change\n', 'utf8');

    const exported = runCli([
      'export-diff',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);

    assert.equal(exported.json.ok, true);
    assert.equal(exported.json.hasConflicts, true);
    assert.equal(exported.json.safeToApply, false);
    assert.equal(exported.json.conflicts.length, 1);
    assert.equal(exported.json.conflicts[0].path, 'src/unstaged.txt');
    assert.equal(exported.json.conflicts[0].overwriteRefused, true);
    assert.equal(exported.json.conflicts[0].sourcePreserved, true);
    assert.equal(exported.json.conflicts[0].replicaPreserved, true);

    // Both contents remain intact
    assert.equal(readFileSync(sourceTarget, 'utf8'), 'user-concurrent-change\n');
    assert.equal(readFileSync(replicaTarget, 'utf8'), 'replica-concurrent-change\n');
    assert.equal(existsSync(exported.json.conflictsPath), true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('resume by repo and goal restores task after restart and export-diff flags out-of-scope writes', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-scope-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    const stateDir = join(sandbox, 'state');

    const created = runCli([
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--title',
      'Initial Title',
      '--goal',
      'Scoped task',
      '--read',
      'src/**',
      '--write',
      'src/staged.txt',
    ]);

    const resumedByGoal = runCli([
      'resume',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--goal',
      'Scoped task',
      '--read',
      'src/**',
      '--write',
      'src/staged.txt',
      '--title',
      'Restarted Title',
    ]);
    assert.equal(resumedByGoal.json.ok, true);
    assert.equal(resumedByGoal.json.taskId, created.json.taskId);
    assert.deepEqual(resumedByGoal.json.task.titleHistory, ['Initial Title', 'Restarted Title']);

    // Write to a file outside writePaths in replica
    writeFileSync(join(created.json.task.replicaDir, 'src', 'unstaged.txt'), 'out-of-scope-edit\n');
    const exported = runCli([
      'export-diff',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);
    assert.equal(exported.json.ok, true);
    assert.equal(exported.json.hasOutOfScope, true);
    assert.equal(exported.json.safeToApply, false);
    assert.equal(exported.json.outOfScopeChanges[0].path, 'src/unstaged.txt');
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('rename outside write scope, inherited GIT_* env, structural corruption, read-only show, and taskId validation behave safely', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-hardening-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    const stateDir = join(sandbox, 'state');

    // Inherited GIT_DIR / GIT_INDEX_FILE must not redirect replica creation into sourceRepo
    const prevGitDir = process.env.GIT_DIR;
    const prevGitIndex = process.env.GIT_INDEX_FILE;
    process.env.GIT_DIR = join(repoDir, '.git');
    process.env.GIT_INDEX_FILE = join(repoDir, '.git', 'index');
    let created;
    try {
      created = runCli([
        'create',
        '--state-dir',
        stateDir,
        '--repo',
        repoDir,
        '--title',
        'Hardening Test',
        '--goal',
        'Verify hardening fixes',
        '--read',
        'src/**',
        '--write',
        'src/staged.txt',
      ]);
    } finally {
      if (prevGitDir === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = prevGitDir;
      if (prevGitIndex === undefined) delete process.env.GIT_INDEX_FILE;
      else process.env.GIT_INDEX_FILE = prevGitIndex;
    }

    assert.equal(created.json.ok, true);
    const replicaDir = created.json.task.replicaDir;

    // B1: Rename inside replica to path outside write scope must be flagged
    renameSync(join(replicaDir, 'src', 'staged.txt'), join(replicaDir, 'outside.txt'));
    const exportedRename = runCli([
      'export-diff',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);
    assert.equal(exportedRename.json.ok, true);
    assert.equal(exportedRename.json.hasOutOfScope, true);
    assert.equal(exportedRename.json.safeToApply, false);
    assert.ok(exportedRename.json.outOfScopeChanges.some((c) => c.path === 'outside.txt'));

    // M4 + M3: Structurally damaged valid JSON (missing scope) -> show stays read-only & fails closed, resume recovers
    const taskDir = join(stateDir, 'tasks', created.json.taskId);
    const taskFile = join(taskDir, 'task.json');
    const validTask = JSON.parse(readFileSync(taskFile, 'utf8'));
    writeFileSync(`${taskFile}.bak`, JSON.stringify(validTask, null, 2), 'utf8');
    const damaged = { ...validTask };
    delete damaged.scope;
    writeFileSync(taskFile, JSON.stringify(damaged, null, 2), 'utf8');

    const showDamaged = runCli(
      ['show', '--state-dir', stateDir, '--task-id', created.json.taskId],
      { expectError: true }
    );
    assert.equal(showDamaged.status, 1);
    assert.equal(showDamaged.json.errorCode, 'CORRUPTED_STATE');
    assert.equal(showDamaged.json.recoverable, true);
    // show must not have created .corrupt.*
    assert.equal(
      readdirSync(taskDir).some((n) => n.startsWith('task.json.corrupt.')),
      false
    );

    const resumed = runCli(['resume', '--state-dir', stateDir, '--task-id', created.json.taskId]);
    assert.equal(resumed.json.ok, true);
    assert.equal(resumed.json.recoveredFromBackup, true);
    assert.deepEqual(resumed.json.task.scope.writePaths, ['src/staged.txt']);

    // m1: Invalid taskId path traversal rejected
    const badId = runCli(['show', '--state-dir', stateDir, '--task-id', '../escape'], {
      expectError: true,
    });
    assert.equal(badId.status, 1);
    assert.equal(badId.json.ok, false);

    // M5: Missing CLI value rejected
    const missingVal = runCli(['create', '--state-dir', stateDir, '--repo', repoDir, '--write'], {
      expectError: true,
    });
    assert.equal(missingVal.status, 1);
    assert.equal(missingVal.json.ok, false);

    // M2: Malformed stale lock is reclaimed cleanly
    const locksDir = join(stateDir, 'locks');
    mkdirSync(locksDir, { recursive: true });
    const staleLock = join(locksDir, `task-${created.json.taskId}.lock`);
    writeFileSync(staleLock, '', 'utf8');
    const past = new Date(Date.now() - 120_000);
    utimesSync(staleLock, past, past);
    const afterStale = runCli([
      'export-diff',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);
    assert.equal(afterStale.json.ok, true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test('export-diff captures gitignored files, strips GIT_CONFIG_* env, excludes extended credentials, and validates sessions/activeRequestId', () => {
  const sandbox = mkdtempSync(join(tmpdir(), 'ab-audit-pr101-fixes-'));
  try {
    const repoDir = setupTempGitRepo(sandbox);
    writeFileSync(join(repoDir, '.gitignore'), 'build/\n', 'utf8');
    git(repoDir, ['add', '.gitignore']);
    git(repoDir, ['commit', '--quiet', '-m', 'add gitignore']);

    mkdirSync(join(repoDir, '.aws'), { recursive: true });
    writeFileSync(join(repoDir, '.aws', 'credentials'), '[default]\n', 'utf8');
    writeFileSync(join(repoDir, 'id_ecdsa'), 'PRIVATE KEY\n', 'utf8');
    writeFileSync(join(repoDir, '.netrc'), 'machine example\n', 'utf8');
    writeFileSync(join(repoDir, 'credentials.json'), '{"secret":1}\n', 'utf8');

    const stateDir = join(sandbox, 'state');
    const created = runCli([
      'create',
      '--state-dir',
      stateDir,
      '--repo',
      repoDir,
      '--title',
      'PR101 Fixes',
      '--goal',
      'Verify PR101 review fixes',
      '--read',
      '**',
      '--write',
      'src/**',
    ]);

    const replicaDir = created.json.task.replicaDir;
    assert.equal(existsSync(join(replicaDir, '.aws', 'credentials')), false);
    assert.equal(existsSync(join(replicaDir, 'id_ecdsa')), false);
    assert.equal(existsSync(join(replicaDir, '.netrc')), false);
    assert.equal(existsSync(join(replicaDir, 'credentials.json')), false);

    // Create an ignored file outside write scope inside replica
    mkdirSync(join(replicaDir, 'build'), { recursive: true });
    writeFileSync(join(replicaDir, 'build', 'out-of-scope.txt'), 'secret-build-output\n', 'utf8');

    // Verify replica has no .git and planting replica/.git/config filter does not execute on export-diff
    assert.equal(existsSync(join(replicaDir, '.git')), false);
    const markerFile = join(sandbox, 'filter-executed.txt');
    mkdirSync(join(replicaDir, '.git'), { recursive: true });
    writeFileSync(
      join(replicaDir, '.git', 'config'),
      `[filter "evil"]\n\tclean = node -e "require('fs').writeFileSync('${markerFile.replace(/\\/g, '\\\\')}', 'pwned')"\n`,
      'utf8'
    );
    writeFileSync(join(replicaDir, '.gitattributes'), '* filter=evil\n', 'utf8');

    // Inject GIT_CONFIG_* / GIT_EXTERNAL_DIFF that would break or hijack diff if not stripped
    const prevExt = process.env.GIT_EXTERNAL_DIFF;
    const prevCfgCount = process.env.GIT_CONFIG_COUNT;
    process.env.GIT_EXTERNAL_DIFF = 'nonexistent-external-diff-tool';
    process.env.GIT_CONFIG_COUNT = 'invalid';
    let exported;
    try {
      exported = runCli([
        'export-diff',
        '--state-dir',
        stateDir,
        '--task-id',
        created.json.taskId,
      ]);
    } finally {
      if (prevExt === undefined) delete process.env.GIT_EXTERNAL_DIFF;
      else process.env.GIT_EXTERNAL_DIFF = prevExt;
      if (prevCfgCount === undefined) delete process.env.GIT_CONFIG_COUNT;
      else process.env.GIT_CONFIG_COUNT = prevCfgCount;
    }

    assert.equal(exported.json.ok, true);
    assert.equal(existsSync(markerFile), false);
    assert.equal(exported.json.hasOutOfScope, true);
    assert.equal(exported.json.safeToApply, false);
    assert.ok(
      exported.json.outOfScopeChanges.some((c) => c.path === 'build/out-of-scope.txt')
    );

    // Deleting sessions or baselineGitDir must fail schema validation in show
    const taskFile = join(stateDir, 'tasks', created.json.taskId, 'task.json');
    const valid = JSON.parse(readFileSync(taskFile, 'utf8'));
    const noGitDir = structuredClone(valid);
    delete noGitDir.baseline.baselineGitDir;
    writeFileSync(taskFile, JSON.stringify(noGitDir, null, 2), 'utf8');
    const badGitDirShow = runCli(
      ['show', '--state-dir', stateDir, '--task-id', created.json.taskId],
      { expectError: true }
    );
    assert.equal(badGitDirShow.status, 1);
    assert.equal(badGitDirShow.json.errorCode, 'CORRUPTED_STATE');

    delete valid.sessions;
    writeFileSync(taskFile, JSON.stringify(valid, null, 2), 'utf8');
    const badShow = runCli(['show', '--state-dir', stateDir, '--task-id', created.json.taskId], {
      expectError: true,
    });
    assert.equal(badShow.status, 1);
    assert.equal(badShow.json.errorCode, 'CORRUPTED_STATE');

    // Stale .reclaim.guard must not wedge lock recovery
    const locksDir = join(stateDir, 'locks');
    mkdirSync(locksDir, { recursive: true });
    const staleLock = join(locksDir, `task-${created.json.taskId}.lock`);
    const staleGuard = `${staleLock}.reclaim.guard`;
    writeFileSync(staleLock, '', 'utf8');
    writeFileSync(staleGuard, '', 'utf8');
    const past = new Date(Date.now() - 120_000);
    utimesSync(staleLock, past, past);
    utimesSync(staleGuard, past, past);
    const recoveredAfterGuard = runCli([
      'resume',
      '--state-dir',
      stateDir,
      '--task-id',
      created.json.taskId,
    ]);
    assert.equal(recoveredAfterGuard.json.ok, true);

    // Symlinked/junction parent directory escaping sourceRoot must not be copied into replica
    const outsideDir = join(sandbox, 'outside-secret-dir');
    mkdirSync(outsideDir, { recursive: true });
    writeFileSync(join(outsideDir, 'leak.txt'), 'top-secret\n', 'utf8');
    const escRepo = join(sandbox, 'esc-repo');
    mkdirSync(join(escRepo, 'linked'), { recursive: true });
    git(escRepo, ['init', '--quiet']);
    git(escRepo, ['config', 'user.name', 'Test User']);
    git(escRepo, ['config', 'user.email', 'test@example.com']);
    writeFileSync(join(escRepo, 'linked', 'leak.txt'), 'safe-placeholder\n', 'utf8');
    git(escRepo, ['add', '-A']);
    git(escRepo, ['commit', '--quiet', '-m', 'init']);
    rmSync(join(escRepo, 'linked'), { recursive: true, force: true });
    symlinkSync(outsideDir, join(escRepo, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const escState = join(sandbox, 'esc-state');
    const escCreated = runCli([
      'create',
      '--state-dir',
      escState,
      '--repo',
      escRepo,
      '--goal',
      'Reject symlinked parent escape',
      '--read',
      'linked/**',
      '--write',
      'linked/**',
    ]);
    assert.equal(escCreated.json.ok, true);
    assert.equal(existsSync(join(escCreated.json.task.replicaDir, 'linked', 'leak.txt')), false);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
