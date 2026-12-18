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
  'Linux Bubblewrap mount, PID and network isolation: the target sees read-only runtime libraries and a read-only replica, plus one writable per-case effects directory. Controller state and acceptance evidence are not mounted. Node permissions additionally restrict subprocesses and native APIs. Missing isolation blocks validation.';

const BWRAP = '/usr/bin/bwrap';
const TARGET_NODE = '/runtime/node';
const TARGET_REPLICA = '/replica';
const TARGET_EFFECTS = '/effects';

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

function permissionFlags() {
  return [
    '--permission',
    `--allow-fs-read=${TARGET_REPLICA}`,
    `--allow-fs-read=${TARGET_EFFECTS}`,
    `--allow-fs-write=${TARGET_EFFECTS}`,
  ];
}

function spawnIsolated({ execPath, replicaDir, effectDir, nodeArgs, options }) {
  const libraryMounts = ['/lib', '/lib64', '/usr/lib', '/usr/lib64']
    .filter(path => existsSync(path))
    .flatMap(path => ['--ro-bind', realpathSync(path), path]);
  return spawnSync(BWRAP, [
    '--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session',
    '--json-status-fd', '3',
    '--clearenv',
    ...libraryMounts,
    '--dev', '/dev',
    '--ro-bind', realpathSync(execPath), TARGET_NODE,
    '--ro-bind', replicaDir, TARGET_REPLICA,
    '--bind', effectDir, TARGET_EFFECTS,
    '--chdir', TARGET_EFFECTS,
    '--setenv', 'TMPDIR', TARGET_EFFECTS,
    '--setenv', 'AUDIT_EFFECT_DIR', TARGET_EFFECTS,
    '--', TARGET_NODE, ...nodeArgs,
  ], { ...options, stdio: ['pipe', 'pipe', 'pipe', 'pipe'], cwd: effectDir, env: {}, shell: false });
}

function hasTargetExitReceipt(result) {
  if (!Number.isInteger(result.status)) return false;
  try {
    const lastLine = String(result.output?.[3] ?? '').trim().split('\n').at(-1);
    return JSON.parse(lastLine)?.['exit-code'] === result.status;
  } catch {
    return false;
  }
}

function deniedCode(result, key) {
  const value = result?.[key];
  return value === 'ERR_ACCESS_DENIED' ? value : null;
}

export function probeSafeExecution({ execPath = process.execPath } = {}) {
  if (process.platform !== 'linux') return { ok: false, reason: 'linux_isolation_required' };
  if (!existsSync(BWRAP)) return { ok: false, reason: 'bubblewrap_required' };
  const root = mkdtempSync(join(tmpdir(), 'ab-audit-validation-probe-'));
  const readDir = join(root, 'read');
  const effectDir = join(root, 'effect');
  const outsideDir = join(root, 'outside');
  try {
    mkdirSync(readDir);
    mkdirSync(effectDir);
    mkdirSync(outsideDir);
    const outsideSecret = join(outsideDir, 'secret.txt');
    const outsideWrite = join(outsideDir, 'written.txt');
    const probeScript = join(readDir, 'probe.mjs');
    writeFileSync(join(readDir, 'allowed.txt'), 'allowed\n', 'utf8');
    writeFileSync(outsideSecret, 'outside-secret\n', 'utf8');

    const paths = JSON.stringify({
      allowedFile: TARGET_REPLICA + '/allowed.txt',
      outsideSecret,
      outsideWrite,
      outsideDir,
      effectDir: TARGET_EFFECTS,
    });
    writeFileSync(
      probeScript,
      `import fs from 'node:fs';
import net from 'node:net';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
const p = ${paths};
const out = { nodeVersion: process.version };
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

    // This trusted probe deliberately omits Node permissions. Check the mount
    // policy independently of the Node permission checks below.
    const mountProbe = spawnIsolated({
      execPath, replicaDir: realpathSync(readDir), effectDir: realpathSync(effectDir),
      nodeArgs: ['-e', `
const fs = require('node:fs');
const outside = ${JSON.stringify(outsideSecret)};
const allowed = '${TARGET_REPLICA}/allowed.txt';
if (fs.existsSync(outside) || fs.readFileSync(allowed, 'utf8').trim() !== 'allowed') process.exit(1);
try { fs.writeFileSync(allowed, 'changed'); process.exit(2); } catch (err) {
  if (err.code !== 'EROFS') process.exit(3);
}
fs.writeFileSync('${TARGET_EFFECTS}/mount-probe.txt', 'ok');
`],
      options: { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 },
    });
    if (mountProbe.status !== 0 || !hasTargetExitReceipt(mountProbe) || !existsSync(join(effectDir, 'mount-probe.txt'))) {
      return {
        ok: false,
        reason: 'isolation_probe_failed',
        detail: clipText(mountProbe.error?.message || mountProbe.stderr || '').text,
      };
    }

    const res = spawnIsolated({
      execPath, replicaDir: realpathSync(readDir), effectDir: realpathSync(effectDir),
      nodeArgs: [...permissionFlags(), TARGET_REPLICA + '/probe.mjs'],
      options: { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 },
    });
    if (res.error) {
      return {
        ok: false,
        reason: `probe_spawn_failed:${res.error.code || res.error.message}`,
      };
    }
    if (res.status !== 0 || !hasTargetExitReceipt(res) || typeof res.stdout !== 'string' || !res.stdout.trim()) {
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
      nodeVersion: parsed.nodeVersion,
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
  const res = spawnIsolated({
    execPath,
    replicaDir: resolved.replicaDir,
    effectDir: canonicalEffect,
    nodeArgs: [
      ...permissionFlags(),
      TARGET_REPLICA + '/' + relative(resolved.replicaDir, resolved.entryPath),
      ...args,
    ],
    options: {
      encoding: 'utf8',
      input: stdin,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: MAX_OUTPUT_BYTES,
    },
  });
  const durationMs = Number((process.hrtime.bigint() - started) / 1000000n);
  const timedOut = res.error?.code === 'ETIMEDOUT';
  const errorCode = res.error ? res.error.code || 'SPAWN_ERROR' : null;
  const missingReceipt = !res.error && !res.signal && !hasTargetExitReceipt(res);
  return {
    spawned: !missingReceipt,
    failure: missingReceipt ? 'no_target_exit_receipt' : null,
    detail: missingReceipt ? clipText(res.stderr || '').text : null,
    exitCode: typeof res.status === 'number' ? res.status : null,
    signal: res.signal || (res.status > 128 ? 'encoded_child_signal' : null),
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
