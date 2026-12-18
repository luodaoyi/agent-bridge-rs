import { join } from 'node:path';
import { acquireLock, readJsonStrict, writeJsonAtomic } from './store.mjs';

export const TASK_ID_PATTERN = /^task-[a-z0-9]+-[0-9a-f]+$/;

export function assertValidTaskId(taskId) {
  if (!taskId || typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
    throw new Error(`Invalid taskId format: ${taskId}`);
  }
}

export function getTaskLockPath(stateDir, taskId) {
  assertValidTaskId(taskId);
  return join(stateDir, 'locks', `task-${taskId}.lock`);
}

export function getRecordPath(stateDir, taskId, fileName) {
  assertValidTaskId(taskId);
  return join(stateDir, 'tasks', taskId, fileName);
}

export function withTaskLock(stateDir, taskId, fn) {
  const release = acquireLock(getTaskLockPath(stateDir, taskId));
  try {
    return fn();
  } finally {
    release();
  }
}

export function loadRecordState(filePath, { validator, create }) {
  const read = readJsonStrict(filePath, validator);
  if (read.ok) {
    return { ok: true, state: read.data, created: false };
  }
  if (read.reason === 'missing') {
    return { ok: true, state: create(), created: true };
  }
  return {
    ok: false,
    errorCode: 'CORRUPTED_STATE',
    reason: read.reason,
    error: read.error || null,
  };
}

export function saveRecordState(filePath, state, validator) {
  writeJsonAtomic(filePath, state, validator);
}

export function clone(value) {
  return structuredClone(value);
}

export function nowIso(now) {
  return typeof now === 'string' && now ? now : new Date().toISOString();
}

export function uniqStrings(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const value = String(item ?? '').trim();
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function resultError(errorCode, extra = {}) {
  return { ok: false, errorCode, ...extra };
}
