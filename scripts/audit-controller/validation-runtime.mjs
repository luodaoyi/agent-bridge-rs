import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { normalizeRelPath } from './git-baseline.mjs';

export const VALIDATION_RUNTIME_BOUNDARY =
  'Node permission model inside the target process: allow-fs-read limited to the replica and per-case effect directory; allow-fs-write limited to the per-case effect directory; child_process, worker_threads, addons, FFI, network, inspector, WASI and OpenSSL store denied by default; the probe requires a real loopback connect attempt (127.0.0.1:1) to fail with ERR_ACCESS_DENIED; minimal environment without host NODE_OPTIONS/PATH. This is a Node runtime boundary, not an OS sandbox or ACL: processes running under the same OS user remain trusted, and native runtime vulnerabilities are out of scope.';

const MAX_OUTPUT_BYTES = 128 * 1024;
const PROBE_TIMEOUT_MS = 5000;

export function clipText(value, limit = 4096) {
  const text = typeof value === 'string' ? value : String(value ?? '');
  if (text.length <= limit) {
    return { text, truncated: false };
  }
  return { text: text.slice(0, limit), truncated: true };
}

export function isPathInside(parentDir, candidatePath) {
  const parent = resolve(parentDir);
  const candidate = resolve(candidatePath);
  const rel = relative(parent, candidate);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function minimalTargetEnv(effectDir) {
  const env = {
    TMPDIR: effectDir,
    TMP: effectDir,
    TEMP: effectDir,
    AUDIT_EFFECT_DIR: effectDir,
  };
  if (process.platform === 'win32') {
    if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
    if (process.env.windir) env.windir = process.env.windir;
  }
  return env;
}

function permissionFlags(replicaDir, effectDir) {
  return [
    '--permission',
    `--allow-fs-read=${replicaDir}`,
    `--allow-fs-read=${effectDir}`,
    `--allow-fs-write=${effectDir}`,
  ];
}

function deniedCode(result, key) {
  const value = result?.[key];
  return value === 'ERR_ACCESS_DENIED' ? value : null;
}

export function probeSafeExecution({ execPath = process.execPath } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ab-audit-validation-probe-'));
  const readDir = join(root, 'read');
  const effectDir = join(root, 'effect');
  const outsideDir = join(root, 'outside');
  try {
    mkdirSync(readDir);
    mkdirSync(effectDir);
    mkdirSync(outsideDir);
    const allowedFile = join(readDir, 'allowed.txt');
    const outsideSecret = join(outsideDir, 'secret.txt');
    const outsideWrite = join(outsideDir, 'written.txt');
    const probeScript = join(readDir, 'probe.mjs');
    writeFileSync(allowedFile, 'allowed\n', 'utf8');
    writeFileSync(outsideSecret, 'outside-secret\n', 'utf8');

    const paths = JSON.stringify({
      allowedFile,
      outsideSecret,
      outsideWrite,
      outsideDir,
      effectDir,
    });
    writeFileSync(
      probeScript,
      `import fs from 'node:fs';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
const p = ${paths};
const out = {};
try { out.allowedRead = fs.readFileSync(p.allowedFile, 'utf8').trim() === 'allowed'; } catch { out.allowedRead = false; }
try {
  fs.writeFileSync(p.effectDir + '/probe-out.txt', 'ok');
  out.allowedWrite = true;
} catch { out.allowedWrite = false; }
try { fs.readFileSync(p.outsideSecret, 'utf8'); out.outsideReadError = 'NONE'; } catch (e) { out.outsideReadError = e.code || 'ERROR'; }
try { fs.writeFileSync(p.outsideWrite, 'bad'); out.outsideWriteError = 'NONE'; } catch (e) { out.outsideWriteError = e.code || 'ERROR'; }
try { fs.readdirSync(p.outsideDir); out.outsideListError = 'NONE'; } catch (e) { out.outsideListError = e.code || 'ERROR'; }
try { execFileSync(process.execPath, ['-e', '1']); out.childError = 'NONE'; } catch (e) { out.childError = e.code || 'ERROR'; }
try {
  const w = new Worker('process.exit(0)', { eval: true });
  w.terminate();
  out.workerError = 'NONE';
} catch (e) { out.workerError = e.code || 'ERROR'; }
try { process.binding('fs'); out.bindingError = 'NONE'; } catch (e) { out.bindingError = e.code || 'ERROR'; }
out.networkError = await new Promise((resolveNetwork) => {
  let settled = false;
  let timer = null;
  const finish = (value) => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    try { socket.destroy(); } catch {}
    resolveNetwork(value);
  };
  let socket;
  try {
    socket = net.connect(1, '127.0.0.1');
  } catch (e) {
    resolveNetwork(e.code || 'ERROR');
    return;
  }
  timer = setTimeout(() => finish('TIMEOUT'), 1500);
  socket.on('error', (e) => finish(e.code || 'ERROR'));
  socket.on('connect', () => finish('CONNECTED'));
});
console.log(JSON.stringify(out));
`,
      'utf8'
    );

    const res = spawnSync(execPath, [...permissionFlags(readDir, effectDir), probeScript], {
      cwd: effectDir,
      encoding: 'utf8',
      env: minimalTargetEnv(effectDir),
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      shell: false,
    });
    if (res.error) {
      return {
        ok: false,
        reason: `probe_spawn_failed:${res.error.code || res.error.message}`,
      };
    }
    if (res.status !== 0 || typeof res.stdout !== 'string' || !res.stdout.trim()) {
      return {
        ok: false,
        reason: `probe_execution_failed:${res.status ?? 'null'}`,
        detail: clipText(res.stderr || '').text,
      };
    }
    let parsed;
    try {
      parsed = JSON.parse(res.stdout.trim());
    } catch {
      return { ok: false, reason: 'probe_output_invalid' };
    }
    const checks = {
      allowedRead: parsed.allowedRead === true,
      allowedWrite: parsed.allowedWrite === true,
      outsideReadDenied: deniedCode(parsed, 'outsideReadError') === 'ERR_ACCESS_DENIED',
      outsideWriteDenied: deniedCode(parsed, 'outsideWriteError') === 'ERR_ACCESS_DENIED',
      outsideListDenied: deniedCode(parsed, 'outsideListError') === 'ERR_ACCESS_DENIED',
      childProcessDenied: deniedCode(parsed, 'childError') === 'ERR_ACCESS_DENIED',
      workerThreadDenied: deniedCode(parsed, 'workerError') === 'ERR_ACCESS_DENIED',
      processBindingDenied: deniedCode(parsed, 'bindingError') === 'ERR_ACCESS_DENIED',
      networkDenied: deniedCode(parsed, 'networkError') === 'ERR_ACCESS_DENIED',
      outsideFileUnchanged:
        existsSync(outsideSecret) && readFileSync(outsideSecret, 'utf8') === 'outside-secret\n',
      outsideWriteAbsent: !existsSync(outsideWrite),
    };
    const failedChecks = Object.entries(checks)
      .filter(([, passed]) => !passed)
      .map(([name]) => name);
    if (failedChecks.length > 0) {
      return {
        ok: false,
        reason: `probe_checks_failed:${failedChecks.join(',')}`,
        checks,
      };
    }
    return {
      ok: true,
      nodeVersion: process.version,
      checks,
      boundary: VALIDATION_RUNTIME_BOUNDARY,
    };
  } catch (error) {
    return { ok: false, reason: `probe_error:${error.message}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function resolveEntryFile({ replicaDir, entry }) {
  let normalized;
  try {
    normalized = normalizeRelPath(entry);
  } catch (error) {
    return { ok: false, reason: 'entry_invalid', detail: error.message };
  }
  if (normalized === '.' || normalized === '.git' || normalized.startsWith('.git/')) {
    return { ok: false, reason: 'entry_invalid' };
  }
  const canonicalReplica = realpathSync(replicaDir);
  const candidate = resolve(canonicalReplica, normalized);
  if (!isPathInside(canonicalReplica, candidate)) {
    return { ok: false, reason: 'entry_outside_replica' };
  }
  if (!existsSync(candidate)) {
    return { ok: false, reason: 'entry_missing' };
  }
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { ok: false, reason: 'entry_not_regular' };
  }
  const canonicalEntry = realpathSync(candidate);
  if (!isPathInside(canonicalReplica, canonicalEntry)) {
    return { ok: false, reason: 'entry_outside_replica' };
  }
  return { ok: true, normalized, entryPath: canonicalEntry, replicaDir: canonicalReplica };
}

export function runTargetCase({
  entry,
  args,
  stdin,
  timeoutMs,
  replicaDir,
  effectDir,
  execPath = process.execPath,
}) {
  const resolved = resolveEntryFile({ replicaDir, entry });
  if (!resolved.ok) {
    return {
      spawned: false,
      failure: resolved.reason,
      exitCode: null,
      signal: null,
      timedOut: false,
      stdout: '',
      stderr: '',
      errorCode: null,
      durationMs: 0,
    };
  }
  const canonicalEffect = realpathSync(effectDir);
  const started = process.hrtime.bigint();
  const res = spawnSync(
    execPath,
    [...permissionFlags(resolved.replicaDir, canonicalEffect), resolved.entryPath, ...args],
    {
      cwd: canonicalEffect,
      encoding: 'utf8',
      env: minimalTargetEnv(canonicalEffect),
      input: stdin,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
      shell: false,
    }
  );
  const durationMs = Number((process.hrtime.bigint() - started) / 1000000n);
  const timedOut = res.error?.code === 'ETIMEDOUT';
  const errorCode = res.error ? res.error.code || 'SPAWN_ERROR' : null;
  return {
    spawned: true,
    failure: null,
    exitCode: typeof res.status === 'number' ? res.status : null,
    signal: res.signal || null,
    timedOut,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    errorCode,
    durationMs,
  };
}

export function safeReadEffectFile(effectDir, relPath, maxBytes = MAX_OUTPUT_BYTES) {
  const normalized = normalizeRelPath(relPath);
  if (normalized === '.') {
    return { exists: false, regular: false, buffer: null };
  }
  const candidate = resolve(effectDir, normalized);
  if (!isPathInside(effectDir, candidate)) {
    return { exists: false, regular: false, buffer: null };
  }
  if (!existsSync(candidate)) {
    return { exists: false, regular: false, buffer: null };
  }
  const stat = lstatSync(candidate);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, regular: false, buffer: null };
  }
  // The target has exited; larger output cannot match the frozen expected bytes.
  if (stat.size > maxBytes) return { exists: true, regular: true, buffer: null };
  const canonicalEffect = realpathSync(effectDir);
  const canonicalFile = realpathSync(candidate);
  if (!isPathInside(canonicalEffect, canonicalFile)) {
    return { exists: true, regular: false, buffer: null };
  }
  return { exists: true, regular: true, buffer: readFileSync(canonicalFile) };
}
