import { createHash } from 'node:crypto';
import { existsSync, readdirSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createIsolatedReplica,
  exportDeliverableDiff,
  inspectGitRepo,
  normalizeScopeList,
} from './git-baseline.mjs';
import {
  acquireLock,
  ensureDir,
  inspectJsonWithBackup, isTaskActive,
  newId,
  readJsonStrict,
  readJsonWithBackup,
  writeFileSyncAtomicRaw,
  writeJsonAtomic,
} from './store.mjs';

const TERMINAL_PHASES = new Set(['PASSED', 'UNRESOLVED', 'INCOMPLETE', 'NEEDS_DECISION']);
const TASK_ID_PATTERN = /^task-[a-z0-9]+-[0-9a-f]+$/;

const DEFAULT_LIMITS = {
  maxAuditRounds: 3,
  maxTotalRounds: 5,
  maxFixAttemptsPerRootCause: 2,
  maxDesignReviews: 1,
  maxNoGainBatches: 2,
};

const DEFAULT_ROLES = {
  host: { role: 'agy-host' },
  implementer: { worker: 'pi', model: null, reasoning: null },
  auditor: { worker: 'pi', model: null, reasoning: null },
};

export function resolveDefaultStateDir() {
  if (process.env.AGENT_BRIDGE_AUDIT_STATE_DIR) {
    return resolve(process.env.AGENT_BRIDGE_AUDIT_STATE_DIR);
  }
  return join(homedir(), '.agent-bridge', 'audit-tasks');
}

function assertValidTaskId(taskId) {
  if (!taskId || typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
    throw new Error(`Invalid taskId format: ${taskId}`);
  }
}

function normalizeGoal(goal) {
  return String(goal || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeAcceptance(acceptance, acceptanceVersion = 1) {
  const items = Array.isArray(acceptance)
    ? acceptance
    : typeof acceptance === 'string' && acceptance.trim()
      ? [acceptance.trim()]
      : [];
  return {
    version: Number.isInteger(acceptanceVersion) && acceptanceVersion > 0 ? acceptanceVersion : 1,
    items: items.map((item, idx) => {
      if (typeof item === 'string') {
        return { id: `AC-${idx + 1}`, description: item.trim() };
      }
      return {
        id: String(item.id || `AC-${idx + 1}`),
        description: String(item.description || item.text || '').trim(),
      };
    }),
  };
}

function computeIdentityKey({ canonicalRoot, goal, scope }) {
  const payload = JSON.stringify({
    canonicalRoot,
    goal: normalizeGoal(goal),
    readPaths: scope.readPaths,
    writePaths: scope.writePaths,
  });
  return createHash('sha256').update(payload).digest('hex');
}

function scopePrefix(pattern) {
  // A literal path covers itself and its descendants, not similarly named siblings.
  const wildcard = pattern.search(/[*?]/);
  return pattern === '.' ? '' : wildcard < 0 ? `${pattern}/` : pattern.slice(0, wildcard);
}

function scopesOverlap(a, b) {
  const [left, right] = [a, b].map(s => [...s.readPaths, ...s.writePaths].map(scopePrefix));
  return left.some(x => right.some(y => x.startsWith(y) || y.startsWith(x)));
}

function applyTitle(task, title) {
  const clean = String(title || '').trim();
  const history = Array.isArray(task.titleHistory) ? task.titleHistory : [task.title];
  if (!clean || clean === task.title) return false;
  if (!history.includes(clean)) history.push(clean);
  Object.assign(task, { title: clean, titleHistory: history, updatedAt: new Date().toISOString() });
  return true;
}

export function isValidTaskSchema(obj) {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      obj.schemaVersion === 1 &&
      typeof obj.taskId === 'string' &&
      TASK_ID_PATTERN.test(obj.taskId) &&
      typeof obj.identityKey === 'string' &&
      typeof obj.goal === 'string' &&
      obj.acceptance &&
      typeof obj.acceptance.version === 'number' &&
      Array.isArray(obj.acceptance.items) &&
      obj.scope &&
      Array.isArray(obj.scope.readPaths) &&
      obj.scope.readPaths.every((p) => typeof p === 'string') &&
      Array.isArray(obj.scope.writePaths) &&
      obj.scope.writePaths.every((p) => typeof p === 'string') &&
      obj.repo &&
      typeof obj.repo.canonicalRoot === 'string' &&
      obj.baseline &&
      typeof obj.baseline.baselineCommit === 'string' &&
      typeof obj.baseline.baselineGitDir === 'string' &&
      obj.baseline.baselineGitDir.length > 0 &&
      typeof obj.baseline.baselineSnapshotId === 'string' &&
      obj.baseline.fileDigests &&
      typeof obj.baseline.fileDigests === 'object' &&
      obj.limits &&
      typeof obj.limits === 'object' &&
      obj.roles &&
      typeof obj.roles === 'object' &&
      typeof obj.phase === 'string' &&
      typeof obj.currentSnapshotId === 'string' &&
      (obj.activeRequestId === null || typeof obj.activeRequestId === 'string') &&
      obj.sessions &&
      typeof obj.sessions === 'object' &&
      'implementerSessionId' in obj.sessions &&
      'auditorSessionId' in obj.sessions &&
      typeof obj.replicaDir === 'string'
  );
}

function getAllowedActions(task) {
  if (TERMINAL_PHASES.has(task.phase)) {
    return ['show', 'export-diff'];
  }
  return ['show', 'resume', 'export-diff'];
}

function getTaskPaths(stateDir, taskId) {
  assertValidTaskId(taskId);
  const taskDir = join(stateDir, 'tasks', taskId);
  return {
    taskDir,
    taskFile: join(taskDir, 'task.json'),
    intentFile: join(taskDir, 'intent.json'),
    replicaDir: join(taskDir, 'replica'),
    baselineGitDir: join(taskDir, 'baseline.git'),
    patchFile: join(taskDir, 'deliverable.patch'),
    conflictsFile: join(taskDir, 'conflicts.json'),
    tempIndexFile: join(taskDir, 'tmp-diff-index'),
  };
}

function scanAllTasks(stateDir) {
  const tasksRoot = join(stateDir, 'tasks');
  if (!existsSync(tasksRoot)) {
    return [];
  }
  const results = [];
  for (const entry of readdirSync(tasksRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      continue;
    }
    const taskId = entry.name;
    if (!TASK_ID_PATTERN.test(taskId)) {
      results.push({ taskId, ok: false, reason: 'invalid_task_id', task: null, repoRoot: null });
      continue;
    }
    const { taskDir, taskFile } = getTaskPaths(stateDir, taskId);
    const inspected = inspectJsonWithBackup(taskFile, isValidTaskSchema);
    if (inspected.ok) {
      results.push({
        taskId,
        ok: true, active: isTaskActive(taskDir, inspected.data, TERMINAL_PHASES),
        task: inspected.data,
        repoRoot: inspected.data.repo.canonicalRoot,
      });
    } else {
      results.push({
        taskId,
        ok: false,
        reason: inspected.reason,
        task: null,
        repoRoot: inspected.data?.repo?.canonicalRoot || null,
      });
    }
  }
  return results;
}

function formatHostEnvelope(command, task, extra = {}) {
  const paths = getTaskPaths(extra.stateDir || '', task.taskId);
  return {
    ok: true,
    command,
    taskId: task.taskId,
    phase: task.phase,
    allowedActions: getAllowedActions(task),
    snapshotId: task.currentSnapshotId,
    baselineSnapshotId: task.baseline.baselineSnapshotId,
    activeRequestId: task.activeRequestId,
    sessions: task.sessions,
    evidenceRefs: {
      taskFile: paths.taskFile,
      replicaDir: task.replicaDir,
      patchFile: existsSync(paths.patchFile) ? paths.patchFile : null,
    },
    ...extra,
    task,
  };
}

export function createTask({
  stateDir = resolveDefaultStateDir(),
  repoDir,
  title = '',
  goal,
  acceptance = [],
  acceptanceVersion = 1,
  readPaths = [],
  writePaths = [],
  limits = {},
  roles = {},
  identityDecision = null,
  hostPlan = null,
}) {
  if (!goal || !String(goal).trim()) {
    throw new Error('Task goal is required');
  }
  const sourceInfo = inspectGitRepo(repoDir);
  const scope = {
    readPaths: normalizeScopeList(readPaths),
    writePaths: normalizeScopeList(writePaths),
  };
  const identityKey = computeIdentityKey({
    canonicalRoot: sourceInfo.canonicalRoot,
    goal,
    scope,
  });

  const decision = identityDecision == null ? null : { reason: typeof identityDecision === 'object' ? String(identityDecision.reason || '').trim() : '' };
  if (identityDecision != null && !decision.reason) throw new Error('Identity decision requires a reason');
  const lockKey = createHash('sha256').update(sourceInfo.canonicalRoot).digest('hex').slice(0, 16);
  const repoLockPath = join(stateDir, 'locks', `repo-${lockKey}.lock`);
  const releaseRepoLock = acquireLock(repoLockPath);

  let matchedTaskId = null;
  try {
    const existingList = scanAllTasks(stateDir);
    const corruptedForRepo = existingList.find(
      (item) => !item.ok && (!item.repoRoot || item.repoRoot === sourceInfo.canonicalRoot)
    );
    const activeMatch = existingList.find(
      (item) => item.ok && item.active && item.task.identityKey === identityKey
    );
    const overlapping = activeMatch ? [] : existingList.filter((item) => item.ok && item.active && item.task.repo.canonicalRoot === sourceInfo.canonicalRoot && scopesOverlap(item.task.scope, scope));

    if (activeMatch) {
      matchedTaskId = activeMatch.taskId;
    } else if (corruptedForRepo) {
      return {
        ok: false, command: 'create', errorCode: 'CORRUPTED_STATE', taskId: corruptedForRepo.taskId,
        message: `Existing task state is corrupted (${corruptedForRepo.taskId}); refusing to create a duplicate or reset state.`,
      };
    } else if (overlapping.length && !decision) {
      return {
        ok: false, command: 'create', errorCode: 'AMBIGUOUS_ACTIVE_TASK', taskId: overlapping[0].taskId,
        message: `Active task ${overlapping[0].taskId} may overlap this scope; provide identityDecision.reason to create a separate task.`,
      };
    } else {
      const taskId = newId('task');
      const finalPaths = getTaskPaths(stateDir, taskId);
      const stagingDir = join(stateDir, 'staging', taskId);
      const stagingReplicaDir = join(stagingDir, 'replica');
      const stagingGitDir = join(stagingDir, 'baseline.git');
      const stagingTaskFile = join(stagingDir, 'task.json');

      ensureDir(stagingDir);
      try {
        const replicaInfo = createIsolatedReplica({
          sourceInfo,
          replicaDir: stagingReplicaDir,
          gitDir: stagingGitDir,
          scope,
        });

        const now = new Date().toISOString();
        const cleanTitle = String(title || '').trim() || normalizeGoal(goal).slice(0, 80);
        const task = {
          schemaVersion: 1,
          taskId,
          identityKey,
          title: cleanTitle,
          titleHistory: [cleanTitle],
          goal: String(goal).trim(),
          acceptance: normalizeAcceptance(acceptance, acceptanceVersion),
          scope,
          repo: {
            canonicalRoot: sourceInfo.canonicalRoot,
            branch: sourceInfo.branch,
            headCommit: sourceInfo.headCommit,
          },
          baseline: {
            baselineCommit: replicaInfo.baselineCommit,
            baselineGitDir: finalPaths.baselineGitDir,
            baselineSnapshotId: replicaInfo.baselineSnapshotId,
            stagedFiles: sourceInfo.stagedFiles,
            unstagedFiles: sourceInfo.unstagedFiles,
            untrackedFiles: sourceInfo.untrackedFiles,
            copiedFiles: replicaInfo.copiedFiles,
            fileDigests: replicaInfo.fileDigests,
          },
          limits: { ...DEFAULT_LIMITS, ...limits },
          roles: {
            host: { ...DEFAULT_ROLES.host, ...(roles.host || {}) },
            implementer: { ...DEFAULT_ROLES.implementer, ...(roles.implementer || {}) },
            auditor: { ...DEFAULT_ROLES.auditor, ...(roles.auditor || {}) },
          },
          ...(hostPlan && { managed: true }),
          ...(decision && overlapping.length ? { identityDecision: { ...decision, priorTaskId: overlapping[0].taskId } } : {}),
          phase: 'initialized',
          currentSnapshotId: replicaInfo.baselineSnapshotId,
          activeRequestId: null,
          sessions: {
            implementerSessionId: null,
            auditorSessionId: null,
          },
          replicaDir: finalPaths.replicaDir,
          createdAt: now,
          updatedAt: now,
        };

        if (hostPlan) {
          writeJsonAtomic(join(stagingDir, 'host.json'), {
            taskId, revision: 0, phase: 'freeze', plan: hostPlan, history: [], reports: [],
            snapshotId: task.currentSnapshotId, intent: null,
          });
        }
        writeJsonAtomic(stagingTaskFile, task, isValidTaskSchema);
        ensureDir(join(stateDir, 'tasks'));
        renameSync(stagingDir, finalPaths.taskDir);
        return formatHostEnvelope('create', task, { stateDir, reused: false });
      } catch (error) {
        rmSync(stagingDir, { recursive: true, force: true });
        throw error;
      }
    }
  } finally {
    releaseRepoLock();
  }

  // Acquire task lock before reading/updating an existing task (prevents M1 lost updates).
  const taskLockPath = join(stateDir, 'locks', `task-${matchedTaskId}.lock`);
  const releaseTaskLock = acquireLock(taskLockPath);
  try {
    const paths = getTaskPaths(stateDir, matchedTaskId);
    const readRes = readJsonStrict(paths.taskFile, isValidTaskSchema);
    if (!readRes.ok) {
      return {
        ok: false,
        command: 'create',
        errorCode: 'CORRUPTED_STATE',
        taskId: matchedTaskId,
        message: `Matched task ${matchedTaskId} became unreadable during reuse.`,
      };
    }
    const existing = readRes.data;
    if (applyTitle(existing, title)) {
      writeJsonAtomic(paths.taskFile, existing, isValidTaskSchema);
    }
    return formatHostEnvelope('create', existing, { stateDir, reused: true });
  } finally {
    releaseTaskLock();
  }
}

export function showTask({ stateDir = resolveDefaultStateDir(), taskId }) {
  const paths = getTaskPaths(stateDir, taskId);
  const inspected = inspectJsonWithBackup(paths.taskFile, isValidTaskSchema);
  const pendingIntent = readJsonStrict(paths.intentFile);

  if (!inspected.ok) {
    return {
      ok: false,
      command: 'show',
      errorCode: inspected.corrupted ? 'CORRUPTED_STATE' : 'TASK_NOT_FOUND',
      taskId,
      corrupted: inspected.corrupted,
      recoverable: inspected.recoverable,
      backupPath: inspected.backupPath,
      pendingIntent: pendingIntent.ok ? pendingIntent.data : null,
    };
  }

  return formatHostEnvelope('show', inspected.data, {
    stateDir,
    pendingIntent: pendingIntent.ok ? pendingIntent.data : null,
    recoveryNeeded: pendingIntent.ok,
  });
}

export function resumeTask({
  stateDir = resolveDefaultStateDir(),
  taskId = null,
  repoDir = null,
  goal = null,
  readPaths = [],
  writePaths = [],
  title = '',
  recoverBackup = true,
}) {
  let targetTaskId = taskId;
  if (!targetTaskId) {
    if (!repoDir || !goal) {
      throw new Error('Either taskId or (repoDir + goal) is required for resume');
    }
    const sourceInfo = inspectGitRepo(repoDir);
    const scope = {
      readPaths: normalizeScopeList(readPaths),
      writePaths: normalizeScopeList(writePaths),
    };
    const identityKey = computeIdentityKey({
      canonicalRoot: sourceInfo.canonicalRoot,
      goal,
      scope,
    });
    const found = scanAllTasks(stateDir).find(
      (item) => item.ok && item.active && item.task.identityKey === identityKey
    );
    if (!found) {
      return {
        ok: false,
        command: 'resume',
        errorCode: 'TASK_NOT_FOUND',
        message: 'No matching incomplete task found to resume.',
      };
    }
    targetTaskId = found.taskId;
  }

  const paths = getTaskPaths(stateDir, targetTaskId);
  const lockPath = join(stateDir, 'locks', `task-${targetTaskId}.lock`);
  const release = acquireLock(lockPath);
  try {
    const readRes = readJsonWithBackup(paths.taskFile, isValidTaskSchema);
    const pendingIntent = readJsonStrict(paths.intentFile);

    if (!readRes.ok && !(readRes.recoverable && recoverBackup && readRes.data)) {
      return {
        ok: false,
        command: 'resume',
        errorCode: readRes.corrupted ? 'CORRUPTED_STATE' : 'TASK_NOT_FOUND',
        taskId: targetTaskId,
        corrupted: readRes.corrupted,
        recoverable: readRes.recoverable,
        corruptedPath: readRes.corruptedPath,
        backupPath: readRes.backupPath,
      };
    }

    const task = readRes.data;
    const recoveredFromBackup = Boolean(readRes.corrupted && readRes.recoverable);
    if (!existsSync(task.replicaDir)) {
      return {
        ok: false,
        command: 'resume',
        errorCode: 'MISSING_REPLICA',
        taskId: targetTaskId,
        message: `Replica directory is missing: ${task.replicaDir}`,
      };
    }

    const hadTitle = Boolean(String(title || '').trim());
    applyTitle(task, title);
    if (recoveredFromBackup || hadTitle) {
      task.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.taskFile, task, isValidTaskSchema);
    }
    if (pendingIntent.ok && existsSync(paths.intentFile)) {
      unlinkSync(paths.intentFile);
    }

    return formatHostEnvelope('resume', task, {
      stateDir,
      recoveredFromBackup,
      corruptedPath: readRes.corruptedPath,
      pendingIntent: pendingIntent.ok ? pendingIntent.data : null,
    });
  } finally {
    release();
  }
}

export function exportTaskDiff({ stateDir = resolveDefaultStateDir(), taskId }) {
  const paths = getTaskPaths(stateDir, taskId);
  const lockPath = join(stateDir, 'locks', `task-${taskId}.lock`);
  const release = acquireLock(lockPath);

  try {
    const inspected = inspectJsonWithBackup(paths.taskFile, isValidTaskSchema);
    if (!inspected.ok) {
      return {
        ok: false,
        command: 'export-diff',
        errorCode: inspected.corrupted ? 'CORRUPTED_STATE' : 'TASK_NOT_FOUND',
        taskId,
        corrupted: inspected.corrupted,
        recoverable: inspected.recoverable,
        backupPath: inspected.backupPath,
      };
    }

    const task = inspected.data;
    const diffResult = exportDeliverableDiff({
      sourceRoot: task.repo.canonicalRoot,
      replicaDir: task.replicaDir,
      baseline: task.baseline,
      scope: task.scope,
      tempIndexPath: paths.tempIndexFile,
    });

    ensureDir(paths.taskDir);
    writeJsonAtomic(paths.intentFile, {
      action: 'export-diff',
      taskId: task.taskId,
      startedAt: new Date().toISOString(),
    });
    writeFileSyncAtomicRaw(paths.patchFile, diffResult.patchBuffer);
    if (diffResult.hasConflicts) {
      writeJsonAtomic(paths.conflictsFile, {
        taskId: task.taskId,
        detectedAt: new Date().toISOString(),
        conflicts: diffResult.conflicts,
      });
    }

    if (diffResult.currentSnapshotId !== task.currentSnapshotId) {
      task.currentSnapshotId = diffResult.currentSnapshotId;
      task.updatedAt = new Date().toISOString();
      writeJsonAtomic(paths.taskFile, task, isValidTaskSchema);
    }
    if (existsSync(paths.intentFile)) {
      unlinkSync(paths.intentFile);
    }

    return formatHostEnvelope('export-diff', task, {
      stateDir,
      changedFiles: diffResult.changedFiles,
      outOfScopeChanges: diffResult.outOfScopeChanges,
      conflicts: diffResult.conflicts,
      hasConflicts: diffResult.hasConflicts,
      hasOutOfScope: diffResult.hasOutOfScope,
      safeToApply: diffResult.safeToApply,
      patchPath: paths.patchFile,
      conflictsPath: diffResult.hasConflicts ? paths.conflictsFile : null,
      patch: diffResult.patch,
    });
  } finally {
    release();
  }
}

export function listTasks({ stateDir = resolveDefaultStateDir() } = {}) {
  const entries = scanAllTasks(stateDir);
  return {
    ok: true,
    command: 'list',
    stateDir,
    tasks: entries.map((entry) =>
      entry.ok
        ? {
            taskId: entry.taskId,
            corrupted: false,
            title: entry.task.title,
            phase: entry.task.phase,
            repoRoot: entry.task.repo.canonicalRoot,
            currentSnapshotId: entry.task.currentSnapshotId,
            updatedAt: entry.task.updatedAt,
          }
        : {
            taskId: entry.taskId,
            corrupted: true,
            reason: entry.reason,
          }
    ),
  };
}
