import { spawn as nodeSpawn } from 'node:child_process';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { acquireLock, readJsonStrict, writeJsonAtomic } from './store.mjs';
import { resolveDefaultStateDir } from './tasks.mjs';

export const OWNER_PREFIX = 'bridge:';

const DEFAULT_TIMEOUT_MS = 120_000;
const VERSION_RE = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)/;
const TASK_ID_RE = /^task-[a-z0-9]+-[0-9a-f]+$/;

export class TransportError extends Error {
  constructor(code, message, { kind = 'communication', details = null } = {}) {
    super(message);
    this.name = 'TransportError';
    this.code = code;
    this.kind = kind;
    this.details = details;
  }
}

export class BridgeProtocolError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'BridgeProtocolError';
    this.code = code;
    this.details = details;
  }
}

export function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

export function failure(status, classification, reason, extra = {}) {
  return {
    ok: false,
    status,
    classification,
    reason,
    codeRejection: false,
    noBenefit: false,
    ...extra,
  };
}

export function sanitizeError(error) {
  return {
    code: error?.code || 'error',
    message: String(error?.message || error || '').slice(0, 500),
  };
}

export function isBeneath(root, candidate) {
  const rel = relative(root, candidate);
  return rel !== '' && !rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel);
}

const THINKING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

export function validateRoleConfig(roles, role) {
  if (role !== 'implementer' && role !== 'auditor') {
    return { ok: false, reason: 'invalid_role' };
  }
  const roleConfig = roles && Object.prototype.hasOwnProperty.call(roles, role) ? roles[role] : null;
  if (!isPlainObject(roleConfig)) return { ok: false, reason: 'missing_role_model' };
  if (roleConfig.worker !== undefined && roleConfig.worker !== 'pi') {
    return { ok: false, reason: 'unsupported_role_worker' };
  }
  if (typeof roleConfig.model !== 'string' || !roleConfig.model.trim()) {
    return { ok: false, reason: 'missing_role_model' };
  }
  let configuredReasoning = null;
  if (roleConfig.reasoning !== undefined && roleConfig.reasoning !== null) {
    if (typeof roleConfig.reasoning !== 'string' || !THINKING_LEVELS.has(roleConfig.reasoning)) {
      return { ok: false, reason: 'invalid_role_reasoning' };
    }
    configuredReasoning = roleConfig.reasoning;
  }
  const configuredModel = roleConfig.model;
  const lastColon = configuredModel.lastIndexOf(':');
  const suffix = lastColon > 0 ? configuredModel.slice(lastColon + 1) : null;
  const hasThinkingSuffix = suffix !== null && THINKING_LEVELS.has(suffix);
  if (hasThinkingSuffix) {
    if (configuredReasoning !== null && configuredReasoning !== suffix) {
      return { ok: false, reason: 'reasoning_model_conflict' };
    }
    return {
      ok: true,
      model: configuredModel,
      configuredModel,
      configuredReasoning,
      reasoning: suffix,
    };
  }
  return {
    ok: true,
    model: configuredReasoning ? `${configuredModel}:${configuredReasoning}` : configuredModel,
    configuredModel,
    configuredReasoning,
    reasoning: configuredReasoning,
  };
}

// Runtime's model field echoes its invocation; the Pi policy receipt cannot prove
// which model or reasoning level the worker/provider actually used.
export function dispatchProvenance(record) {
  const ready = record?.readyAck;
  return {
    requested: { model: record?.configuredModel ?? null, reasoning: record?.configuredReasoning ?? null },
    cli: record?.createAttempts ? {
      worker: 'pi', modelSelector: record.model, reasoningFromSelector: record.reasoning ?? null,
      delivery: record.createResponseReceived === true ? 'response_received' : 'unconfirmed',
    } : null,
    effective: { model: null, reasoning: null, status: 'unverified' },
    createAttempts: record?.createAttempts ?? 0,
    recoveries: record?.recoveries ?? 0,
    runtimePreflightInstanceId: record?.createInstance ?? null,
    runtimeSessionId: record?.sessionId ?? null,
    permissionReceipt: ready ? { sessionId: ready.session, role: ready.role, version: ready.version } : null,
  };
}

export function normalizePolicySpec({ role, root, read, write }) {
  const readList = Array.isArray(read) ? read.slice() : null;
  const writeList = Array.isArray(write) ? write.slice() : [];
  if (!readList || readList.length === 0 || readList.some((p) => typeof p !== 'string' || !p)) {
    throw new Error('policy read scope must contain at least one non-empty pattern');
  }
  if (writeList.some((p) => typeof p !== 'string' || !p)) {
    throw new Error('policy write scope must contain non-empty patterns');
  }
  if (role === 'auditor' && writeList.length > 0) {
    throw new Error('auditor policy must be read-only');
  }
  return { version: 1, role, root, read: readList, write: writeList };
}

function parseNumberLimit(value, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function normalizeLimits(rawLimits = {}, defaults) {
  const input = isPlainObject(rawLimits) ? rawLimits : {};
  return {
    maxRecoveries: Math.min(
      2,
      parseNumberLimit(input.maxRecoveries ?? 2, 'maxRecoveries', { min: 0, max: 2 })
    ),
    absoluteLimitMs: parseNumberLimit(
      input.absoluteLimitMs ?? defaults.absoluteLimitMs,
      'absoluteLimitMs'
    ),
    stallLimitMs: parseNumberLimit(input.stallLimitMs ?? defaults.stallLimitMs, 'stallLimitMs'),
    waitSliceMs: parseNumberLimit(input.waitSliceMs ?? defaults.waitSliceMs, 'waitSliceMs'),
    readyTimeoutMs: parseNumberLimit(
      input.readyTimeoutMs ?? defaults.readyTimeoutMs,
      'readyTimeoutMs',
      { min: 0 }
    ),
    readyPollMs: parseNumberLimit(input.readyPollMs ?? defaults.readyPollMs, 'readyPollMs'),
    pageLimit: parseNumberLimit(input.pageLimit ?? defaults.pageLimit, 'pageLimit', {
      max: 65_536,
    }),
    maxReportBytes: parseNumberLimit(
      input.maxReportBytes ?? defaults.maxReportBytes,
      'maxReportBytes'
    ),
    closeOnFinish: input.closeOnFinish !== false,
  };
}

export function adoptedResult(record, { reused, adopted, closeInfo = {} }) {
  return {
    ok: true,
    status: 'adopted',
    reused,
    adopted,
    requestId: record.requestId,
    role: record.role,
    snapshotId: record.snapshotId,
    sessionId: record.sessionId,
    model: record.model,
    reasoning: record.reasoning,
    report: record.report,
    closed: Boolean(record.closed || closeInfo.closed),
    ...(closeInfo.closed ? { closedNow: true } : {}),
    ...(closeInfo.reason ? { closeReason: closeInfo.reason } : {}),
  };
}

function assertArgs(args) {
  if (!Array.isArray(args) || !args.every((value) => typeof value === 'string')) {
    throw new TransportError('invalid_cli_args', 'CLI arguments must be an array of strings', {
      kind: 'configuration',
    });
  }
}

function chunkToString(chunks) {
  if (chunks.length === 0) return '';
  if (chunks.every((chunk) => typeof chunk === 'string')) return chunks.join('');
  return Buffer.concat(
    chunks.map((chunk) => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8')))
  ).toString('utf8');
}

export function createCliTransport({
  bin = process.env.AGENT_BRIDGE_BIN || 'agent-bridge',
  spawnImpl = nodeSpawn,
  env = process.env,
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  if (typeof bin !== 'string' || !bin.trim()) {
    throw new TransportError('invalid_cli_bin', 'A Runtime CLI executable path is required', {
      kind: 'configuration',
    });
  }
  if (typeof spawnImpl !== 'function') {
    throw new TransportError('invalid_spawn_impl', 'spawnImpl must be a function', {
      kind: 'configuration',
    });
  }
  return {
    bin,
    async run(args, { timeoutMs = defaultTimeoutMs } = {}) {
      assertArgs(args);
      return new Promise((resolvePromise, rejectPromise) => {
        let child;
        try {
          child = spawnImpl(bin, args, {
            shell: false,
            windowsHide: true,
            env,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
        } catch (error) {
          rejectPromise(
            new TransportError('spawn_failed', `failed to spawn Runtime CLI: ${error.message}`)
          );
          return;
        }
        const stdoutChunks = [];
        const stderrChunks = [];
        let settled = false;
        let timer = null;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          fn(value);
        };
        if (child.stdout) child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
        if (child.stderr) child.stderr.on('data', (chunk) => stderrChunks.push(chunk));
        child.on('error', (error) => {
          finish(
            rejectPromise,
            new TransportError('spawn_failed', `failed to run Runtime CLI: ${error.message}`)
          );
        });
        child.on('close', (code, signal) => {
          finish(resolvePromise, {
            status: Number.isInteger(code) ? code : 1,
            signal: signal || null,
            stdout: chunkToString(stdoutChunks),
            stderr: chunkToString(stderrChunks),
          });
        });
        if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
          timer = setTimeout(() => {
            try {
              child.kill();
            } catch {
              // Best effort only.
            }
            finish(
              rejectPromise,
              new TransportError('cli_timeout', `Runtime CLI command timed out after ${timeoutMs}ms`)
            );
          }, timeoutMs);
        }
      });
    },
  };
}

function normalizeRawResult(result) {
  if (typeof result === 'string') {
    return { status: 0, signal: null, stdout: result, stderr: '' };
  }
  if (Buffer.isBuffer(result)) {
    return { status: 0, signal: null, stdout: result.toString('utf8'), stderr: '' };
  }
  if (!result || typeof result !== 'object') {
    throw new TransportError('invalid_transport_result', 'transport returned an invalid result', {
      kind: 'protocol',
    });
  }
  return {
    status: Number.isInteger(result.status) ? result.status : 0,
    signal: result.signal || null,
    stdout: Buffer.isBuffer(result.stdout)
      ? result.stdout.toString('utf8')
      : String(result.stdout ?? ''),
    stderr: Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8')
      : String(result.stderr ?? ''),
  };
}

export async function runRaw(transport, args, options = {}) {
  assertArgs(args);
  const runner = typeof transport === 'function' ? transport : transport?.run;
  if (typeof runner !== 'function') {
    throw new TransportError('missing_transport', 'A CLI transport function or {run} is required', {
      kind: 'configuration',
    });
  }
  try {
    return normalizeRawResult(await runner(args, options));
  } catch (error) {
    if (error instanceof TransportError) throw error;
    throw new TransportError(
      'transport_exception',
      `Runtime CLI transport failed: ${error?.message || String(error)}`
    );
  }
}

export function parseEnvelope(raw, label = 'runtime') {
  const stdout = raw.stdout.trim();
  if (!stdout) {
    throw new TransportError('empty_stdout', `${label} returned empty stdout`, {
      kind: 'protocol',
    });
  }
  let envelope;
  try {
    envelope = JSON.parse(stdout);
  } catch (error) {
    throw new TransportError('invalid_json', `${label} returned invalid JSON: ${error.message}`, {
      kind: 'protocol',
    });
  }
  if (
    !isPlainObject(envelope) ||
    typeof envelope.id !== 'string' ||
    typeof envelope.ok !== 'boolean' ||
    (envelope.ok === true &&
      (!isPlainObject(envelope.result) || typeof envelope.result.type !== 'string')) ||
    (envelope.ok === false &&
      (!isPlainObject(envelope.error) ||
        typeof envelope.error.code !== 'string' ||
        typeof envelope.error.message !== 'string'))
  ) {
    throw new TransportError('invalid_envelope', `${label} returned an invalid response envelope`, {
      kind: 'protocol',
    });
  }
  return envelope;
}

export async function callEnvelope(transport, args, options = {}) {
  const raw = await runRaw(transport, args, options);
  return parseEnvelope(raw, `agent-bridge ${args[0] || 'command'}`);
}

export async function verifyRuntimeVersion(transport, { expectedVersion = null } = {}) {
  const versionRaw = await runRaw(transport, ['--version']);
  if (versionRaw.status !== 0) {
    return {
      ok: false,
      code: 'cli_version_failed',
      message: versionRaw.stderr.trim() || `CLI --version exited ${versionRaw.status}`,
    };
  }
  const match = versionRaw.stdout.match(VERSION_RE);
  if (!match) {
    return { ok: false, code: 'invalid_version_output', message: 'CLI --version has no SemVer' };
  }
  const cliVersion = match[1];
  const status = await callEnvelope(transport, ['server', 'status']);
  if (!status.ok) {
    return {
      ok: false,
      code: status.error.code || 'runtime_status_error',
      message: status.error.message || 'runtime server status failed',
    };
  }
  const info = status.result.type === 'server_info' ? status.result.value : null;
  if (!info || typeof info.version !== 'string' || !info.version.trim()) {
    return {
      ok: false,
      code: 'invalid_server_status',
      message: 'runtime server status did not return server_info.version',
    };
  }
  if (cliVersion !== info.version || (expectedVersion && info.version !== expectedVersion)) {
    return {
      ok: false,
      code: 'runtime_version_mismatch',
      message: `Runtime CLI ${cliVersion} does not match running server ${info.version}`,
      cliVersion,
      serverVersion: info.version,
    };
  }
  return {
    ok: true,
    cliVersion,
    serverVersion: info.version,
    instanceId: typeof info.instance_id === 'string' ? info.instance_id : '',
    info,
  };
}

function bridgeStateValidator(taskId) {
  return (state) =>
    isPlainObject(state) &&
    state.version === 1 &&
    state.taskId === taskId &&
    isPlainObject(state.requests);
}

/**
 * Durable bridge state in the existing task directory under the existing task
 * lock, using bridge-state.json (never tasks.mjs intent.json).
 */
export function createTaskBridgePersistence({
  stateDir = resolveDefaultStateDir(),
  taskId,
} = {}) {
  if (typeof taskId !== 'string' || !TASK_ID_RE.test(taskId)) {
    throw new Error(`Invalid taskId format: ${taskId}`);
  }
  const resolvedStateDir = resolve(stateDir);
  const taskDir = join(resolvedStateDir, 'tasks', taskId);
  const stateFile = join(taskDir, 'bridge-state.json');
  const lockPath = join(resolvedStateDir, 'locks', `task-${taskId}.lock`);
  const validate = bridgeStateValidator(taskId);
  const readUnlocked = () => {
    const result = readJsonStrict(stateFile, validate);
    if (result.ok) return result.data;
    if (result.reason === 'missing') return { version: 1, taskId, requests: {} };
    const error = new Error(`Bridge state is unavailable or corrupted: ${result.reason}`);
    error.code = 'corrupted_state';
    throw error;
  };
  return {
    taskId,
    stateDir: resolvedStateDir,
    taskDir,
    stateFile,
    lockPath,
    policyDir: join(taskDir, 'bridge-policies'),
    read() {
      const release = acquireLock(lockPath);
      try {
        return structuredClone(readUnlocked());
      } finally {
        release();
      }
    },
    update(mutator) {
      const release = acquireLock(lockPath);
      try {
        const state = readUnlocked();
        const result = mutator(state);
        writeJsonAtomic(stateFile, state, validate);
        return result === undefined ? structuredClone(state) : result;
      } finally {
        release();
      }
    },
  };
}
