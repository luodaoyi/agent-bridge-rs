import { createHash } from 'node:crypto';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { normalizeRelPath } from './git-baseline.mjs';
import { acquireLock, ensureDir, readJsonStrict, writeJsonAtomic } from './store.mjs';
import { isValidTaskSchema, resolveDefaultStateDir } from './tasks.mjs';
import { isPathInside } from './validation-runtime.mjs';

const TASK_ID_PATTERN = /^task-[a-z0-9]+-[0-9a-f]+$/;
const CASE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DEFAULT_CASE_TIMEOUT_MS = 2000;
const CONTRACT_KEYS = new Set([
  'schemaVersion',
  'taskId',
  'scope',
  'contractVersion',
  'parentVersion',
  'parentHash',
  'frozenAt',
  'cases',
  'contractHash',
]);
const CASE_KEYS = new Set(['id', 'description', 'entry', 'args', 'stdin', 'timeoutMs', 'expect']);
const EXPECT_KEYS = new Set(['exitCode', 'stdout', 'files']);

export function failure(errorCode, message, extra = {}) {
  return { ok: false, errorCode, message, ...extra };
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function canonicalStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function computeContractHash(body) {
  return createHash('sha256').update(canonicalStringify(body), 'utf8').digest('hex');
}

export function resolveNow(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid timestamp');
  return date;
}

function normalizeCase(input, index) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`Case ${index + 1} must be an object`);
  }
  for (const key of Object.keys(input)) {
    if (!CASE_KEYS.has(key)) throw new Error(`Case ${index + 1} has unsupported field: ${key}`);
  }
  if (typeof input.id !== 'string' || !CASE_ID_PATTERN.test(input.id)) {
    throw new Error(`Case ${index + 1} has invalid id`);
  }
  if (input.description !== undefined && typeof input.description !== 'string') {
    throw new Error(`Case ${input.id} description must be a string`);
  }
  const entry = normalizeRelPath(input.entry);
  if (entry === '.' || entry === '.git' || entry.startsWith('.git/')) {
    throw new Error(`Case ${input.id} has invalid entry`);
  }
  const args = input.args === undefined ? [] : input.args;
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new Error(`Case ${input.id} args must be an array of strings`);
  }
  const stdin = input.stdin === undefined ? '' : input.stdin;
  if (typeof stdin !== 'string') throw new Error(`Case ${input.id} stdin must be a string`);
  const timeoutMs = input.timeoutMs === undefined ? DEFAULT_CASE_TIMEOUT_MS : input.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 10000) {
    throw new Error(`Case ${input.id} timeoutMs must be an integer between 50 and 10000`);
  }
  const expected = input.expect;
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) {
    throw new Error(`Case ${input.id} expect must be an object`);
  }
  for (const key of Object.keys(expected)) {
    if (!EXPECT_KEYS.has(key)) {
      throw new Error(`Case ${input.id} expect has unsupported field: ${key}`);
    }
  }
  const normalizedExpect = { exitCode: 0 };
  if (expected.exitCode !== undefined) {
    if (!Number.isInteger(expected.exitCode) || expected.exitCode < 0 || expected.exitCode > 128) {
      throw new Error(`Case ${input.id} expect.exitCode must be an integer 0..128; higher statuses cannot distinguish signal termination`);
    }
    normalizedExpect.exitCode = expected.exitCode;
  }
  const hasStdout = hasOwn(expected, 'stdout');
  if (hasStdout) {
    if (typeof expected.stdout !== 'string') {
      throw new Error(`Case ${input.id} expect.stdout must be a string`);
    }
    normalizedExpect.stdout = expected.stdout;
  }
  if (hasOwn(expected, 'files')) {
    if (!expected.files || typeof expected.files !== 'object' || Array.isArray(expected.files)) {
      throw new Error(`Case ${input.id} expect.files must be an object`);
    }
    const files = Object.create(null);
    for (const [relPath, content] of Object.entries(expected.files)) {
      const normalized = normalizeRelPath(relPath);
      if (normalized === '.' || normalized === '.git' || normalized.startsWith('.git/')) {
        throw new Error(`Case ${input.id} has invalid side-effect path: ${relPath}`);
      }
      if (hasOwn(files, normalized)) {
        throw new Error(`Case ${input.id} has duplicate side-effect path: ${relPath}`);
      }
      if (typeof content !== 'string') {
        throw new Error(`Case ${input.id} side-effect content must be a string`);
      }
      files[normalized] = content;
    }
    if (Object.keys(files).length > 0) normalizedExpect.files = files;
  }
  if (!hasStdout && !(normalizedExpect.files && Object.keys(normalizedExpect.files).length > 0)) {
    throw new Error(
      `Case ${input.id} must assert stdout or side-effect files; exit code alone is not trusted`
    );
  }
  return {
    id: input.id,
    description: input.description === undefined ? '' : input.description,
    entry,
    args: [...args],
    stdin,
    timeoutMs,
    expect: normalizedExpect,
  };
}

export function normalizeCasesOrFailure(cases) {
  try {
    return { ok: true, cases: normalizeCases(cases) };
  } catch (error) {
    return failure('INVALID_CONTRACT', error.message);
  }
}

export function normalizeCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error('At least one behavioral case is required');
  }
  const seen = new Set();
  return cases.map((item, index) => {
    const normalized = normalizeCase(item, index);
    if (seen.has(normalized.id)) throw new Error(`Duplicate case id: ${normalized.id}`);
    seen.add(normalized.id);
    return normalized;
  });
}

export function resolvePaths({ stateDir, taskId }) {
  if (!taskId || typeof taskId !== 'string' || !TASK_ID_PATTERN.test(taskId)) {
    return failure('INVALID_TASK_ID', `Invalid taskId format: ${taskId}`);
  }
  const root = resolve(stateDir || resolveDefaultStateDir());
  const taskDir = join(root, 'tasks', taskId);
  const validationDir = join(taskDir, 'validation');
  const acceptanceDir = join(validationDir, 'acceptance');
  const evidenceDir = join(validationDir, 'evidence');
  const effectsDir = join(validationDir, 'effects');
  return {
    ok: true,
    stateDir: root,
    taskId,
    taskDir,
    taskFile: join(taskDir, 'task.json'),
    validationDir,
    acceptanceDir,
    evidenceDir,
    effectsDir,
    lockFile: join(validationDir, 'validation.lock'),
    contractFile: (version) => join(acceptanceDir, `v${version}.json`),
  };
}

export function loadTaskContext({ stateDir, taskId }) {
  const paths = resolvePaths({ stateDir, taskId });
  if (!paths.ok) return paths;
  const readRes = readJsonStrict(paths.taskFile, isValidTaskSchema);
  if (!readRes.ok) {
    return failure(
      readRes.reason === 'missing' ? 'TASK_NOT_FOUND' : 'CORRUPTED_TASK',
      `Unable to load task ${taskId}: ${readRes.reason}`
    );
  }
  const task = readRes.data;
  if (!existsSync(task.replicaDir)) {
    return failure('MISSING_REPLICA', `Replica directory is missing: ${task.replicaDir}`);
  }
  return { ok: true, paths, task };
}

export function verifyIsolation(paths, task) {
  ensureDir(paths.validationDir);
  const canonicalValidation = realpathSync(paths.validationDir);
  const canonicalReplica = realpathSync(task.replicaDir);
  if (
    canonicalValidation === canonicalReplica ||
    isPathInside(canonicalReplica, canonicalValidation) ||
    isPathInside(canonicalValidation, canonicalReplica)
  ) {
    return failure('UNSAFE_LAYOUT', 'Validation state directory overlaps the replica directory');
  }
  if (isPathInside(canonicalReplica, paths.taskFile)) {
    return failure('UNSAFE_LAYOUT', 'Task contract is inside the replica directory');
  }
  return { ok: true, validationDir: canonicalValidation, replicaDir: canonicalReplica };
}

function buildContract({ taskId, version, parentVersion, parentHash, frozenAt, cases }) {
  const body = {
    schemaVersion: 1,
    taskId,
    scope: 'task-acceptance',
    contractVersion: version,
    parentVersion,
    parentHash,
    frozenAt,
    cases,
  };
  return { ...body, contractHash: computeContractHash(body) };
}

function corrupted(detail) {
  return { ok: false, reason: 'corrupted', detail };
}

export function loadContractsInternal(paths) {
  if (!existsSync(paths.acceptanceDir)) return { ok: false, reason: 'missing' };
  const entries = readdirSync(paths.acceptanceDir)
    .map((name) => {
      const match = /^v(\d+)\.json$/.exec(name);
      return match ? { name, version: Number(match[1]) } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.version - b.version);
  if (entries.length === 0) return { ok: false, reason: 'missing' };
  const latestVersion = entries[entries.length - 1].version;
  let previous = null;
  let latest = null;
  for (let version = 1; version <= latestVersion; version += 1) {
    const entry = entries.find((item) => item.version === version);
    if (!entry) return corrupted(`missing contract version ${version}`);
    const readRes = readJsonStrict(paths.contractFile(version));
    if (!readRes.ok) return corrupted(`unreadable contract v${version}: ${readRes.reason}`);
    const raw = readRes.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return corrupted(`invalid contract v${version}`);
    }
    for (const key of Object.keys(raw)) {
      if (!CONTRACT_KEYS.has(key)) {
        return corrupted(`unsupported contract field in v${version}: ${key}`);
      }
    }
    const metadataOk =
      raw.schemaVersion === 1 &&
      raw.taskId === paths.taskId &&
      raw.scope === 'task-acceptance' &&
      raw.contractVersion === version &&
      raw.parentVersion === (version === 1 ? null : version - 1) &&
      raw.parentHash === (version === 1 ? null : previous.contractHash) &&
      typeof raw.frozenAt === 'string' &&
      typeof raw.contractHash === 'string';
    if (!metadataOk) return corrupted(`contract v${version} metadata mismatch`);
    let normalizedCases;
    try {
      normalizedCases = normalizeCases(raw.cases);
    } catch (error) {
      return corrupted(`contract v${version}: ${error.message}`);
    }
    if (canonicalStringify(normalizedCases) !== canonicalStringify(raw.cases)) {
      return corrupted(`contract v${version} contains non-normalized case fields`);
    }
    const body = {
      schemaVersion: raw.schemaVersion,
      taskId: raw.taskId,
      scope: raw.scope,
      contractVersion: raw.contractVersion,
      parentVersion: raw.parentVersion,
      parentHash: raw.parentHash,
      frozenAt: raw.frozenAt,
      cases: normalizedCases,
    };
    if (raw.contractHash !== computeContractHash(body)) {
      return corrupted(`contract v${version} hash mismatch`);
    }
    if (previous) {
      if (normalizedCases.length < previous.cases.length) {
        return corrupted(`contract v${version} removed previously frozen cases`);
      }
      for (let i = 0; i < previous.cases.length; i += 1) {
        if (canonicalStringify(normalizedCases[i]) !== canonicalStringify(previous.cases[i])) {
          return corrupted(`contract v${version} altered historical case ${previous.cases[i].id}`);
        }
      }
    }
    previous = { ...body, contractHash: raw.contractHash };
    latest = { contract: previous, version, contractFile: paths.contractFile(version) };
  }
  return { ok: true, contract: latest.contract, version: latest.version, contractFile: latest.contractFile };
}

export function freezeAcceptanceContract({
  stateDir = resolveDefaultStateDir(),
  taskId,
  cases,
  version = 1,
  now = new Date(),
} = {}) {
  try {
    if (version !== 1) {
      return failure('INVALID_CONTRACT', 'Initial frozen acceptance contract must be version 1');
    }
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    const iso = verifyIsolation(ctx.paths, ctx.task);
    if (!iso.ok) return iso;
    const normalized = normalizeCasesOrFailure(cases);
    if (!normalized.ok) return normalized;
    const normalizedCases = normalized.cases;
    const frozenAt = resolveNow(now).toISOString();
    const release = acquireLock(ctx.paths.lockFile);
    try {
      if (existsSync(ctx.paths.acceptanceDir)) {
        const existing = readdirSync(ctx.paths.acceptanceDir).filter((name) =>
          /^v\d+\.json$/.test(name)
        );
        if (existing.length > 0) {
          return failure(
            'CONTRACT_EXISTS',
            'An acceptance contract is already frozen for this task; append new cases instead'
          );
        }
      }
      const contract = buildContract({
        taskId: ctx.paths.taskId,
        version: 1,
        parentVersion: null,
        parentHash: null,
        frozenAt,
        cases: normalizedCases,
      });
      ensureDir(ctx.paths.acceptanceDir);
      const contractFile = ctx.paths.contractFile(1);
      writeJsonAtomic(contractFile, contract);
      return {
        ok: true,
        taskId: ctx.paths.taskId,
        scope: 'task-acceptance',
        contractVersion: 1,
        contractHash: contract.contractHash,
        contract,
        contractFile,
      };
    } finally {
      release();
    }
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}

export function writeAppendedAcceptanceContract({
  stateDir = resolveDefaultStateDir(),
  taskId,
  newCases,
  replay,
  now = new Date(),
} = {}) {
  try {
    if (typeof replay !== 'function') return failure('APPEND_REPLAY_REQUIRED', 'Append requires pre-fix verification');
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    const iso = verifyIsolation(ctx.paths, ctx.task);
    if (!iso.ok) return iso;
    const normalized = normalizeCasesOrFailure(newCases);
    if (!normalized.ok) return normalized;
    const normalizedNew = normalized.cases;
    const frozenAt = resolveNow(now).toISOString();
    const release = acquireLock(ctx.paths.lockFile);
    try {
      const loaded = loadContractsInternal(ctx.paths);
      if (!loaded.ok) {
        return failure(
          loaded.reason === 'missing' ? 'NO_ACCEPTANCE_CONTRACT' : 'ACCEPTANCE_CONTRACT_CORRUPTED',
          loaded.detail || 'Unable to load existing acceptance contract'
        );
      }
      const existingIds = new Set(loaded.contract.cases.map((item) => item.id));
      for (const item of normalizedNew) {
        if (existingIds.has(item.id)) {
          return failure('DUPLICATE_CASE_ID', `Case id already exists in frozen history: ${item.id}`);
        }
      }
      const nextVersion = loaded.version + 1;
      const contract = buildContract({
        taskId: ctx.paths.taskId,
        version: nextVersion,
        parentVersion: loaded.version,
        parentHash: loaded.contract.contractHash,
        frozenAt,
        cases: [...loaded.contract.cases, ...normalizedNew],
      });
      const contractFile = ctx.paths.contractFile(nextVersion);
      if (existsSync(contractFile)) {
        return failure('CONTRACT_EXISTS', `Acceptance contract v${nextVersion} already exists`);
      }
      const replayResult = replay({ ctx, contract, appendedCaseIds: normalizedNew.map(item => item.id) });
      if (!replayResult.ok) return replayResult;
      writeJsonAtomic(contractFile, contract);
      return {
        ok: true,
        replayResult,
        taskId: ctx.paths.taskId,
        scope: 'task-acceptance',
        contractVersion: nextVersion,
        contractHash: contract.contractHash,
        parentVersion: loaded.version,
        parentHash: loaded.contract.contractHash,
        appendedCaseIds: normalizedNew.map((item) => item.id),
        denominator: contract.cases.length,
        previousDenominator: loaded.contract.cases.length,
        contract,
        contractFile,
      };
    } finally {
      release();
    }
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}

export function loadLatestContract({
  stateDir = resolveDefaultStateDir(),
  taskId,
} = {}) {
  try {
    const ctx = loadTaskContext({ stateDir, taskId });
    if (!ctx.ok) return ctx;
    const loaded = loadContractsInternal(ctx.paths);
    if (!loaded.ok) {
      return failure(
        loaded.reason === 'missing' ? 'NO_ACCEPTANCE_CONTRACT' : 'ACCEPTANCE_CONTRACT_CORRUPTED',
        loaded.detail || 'No frozen acceptance contract found'
      );
    }
    return {
      ok: true,
      taskId: ctx.paths.taskId,
      scope: loaded.contract.scope,
      contractVersion: loaded.version,
      contractHash: loaded.contract.contractHash,
      contract: loaded.contract,
      contractFile: loaded.contractFile,
    };
  } catch (error) {
    return failure('VALIDATION_ERROR', error.message);
  }
}
