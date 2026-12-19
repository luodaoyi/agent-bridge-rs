import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { ensureDir } from './store.mjs';

const CREDENTIAL_BASENAMES = new Set([
  '.env',
  '.git-credentials',
  '.npmrc',
  '.pypirc',
  '.netrc',
  '_netrc',
  '.pgpass',
  '.htpasswd',
  '.dockercfg',
  'credentials.json',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
  'id_ecdsa_sk',
  'id_ed25519_sk',
]);

const CREDENTIAL_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];

export function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function normalizeGitPath(gitPath) {
  const raw = String(gitPath || '');
  if (!raw || isAbsolute(raw) || /^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(`Invalid Git relative path: ${gitPath}`);
  }
  const parts = raw.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (parts.length === 0) {
    return '.';
  }
  for (const seg of parts) {
    if (seg === '..') {
      throw new Error(`Invalid Git relative path (traversal not allowed): ${gitPath}`);
    }
  }
  return parts.join('/');
}

export function normalizeRelPath(inputPath) {
  const posix = toPosix(inputPath).trim();
  if (!posix || isAbsolute(posix) || /^[A-Za-z]:\//.test(posix)) {
    throw new Error(`Invalid relative path (absolute not allowed): ${inputPath}`);
  }
  const parts = posix.split('/').filter((seg) => seg !== '' && seg !== '.');
  if (parts.length === 0) {
    return '.';
  }
  for (const seg of parts) {
    if (seg === '..') {
      throw new Error(`Invalid relative path (traversal not allowed): ${inputPath}`);
    }
  }
  return parts.join('/');
}

export function normalizeScopeList(list) {
  if (!Array.isArray(list)) {
    return [];
  }
  const set = new Set();
  for (const item of list) {
    const trimmed = String(item || '').trim();
    if (!trimmed) {
      continue;
    }
    set.add(normalizeRelPath(trimmed));
  }
  return Array.from(set).sort();
}

function globToRegExp(pattern) {
  const norm = normalizeRelPath(pattern);
  if (norm === '.' || norm === '*' || norm === '**') {
    return /^.*$/;
  }
  const clean = norm.endsWith('/') ? `${norm}**` : norm;
  let regex = '^';
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          regex += '(?:.*/)?';
          i += 2;
        } else {
          regex += '.*';
          i += 1;
        }
      } else {
        regex += '[^/]*';
      }
    } else if (ch === '?') {
      regex += '[^/]';
    } else {
      regex += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  if (!clean.includes('*') && !clean.includes('?')) {
    regex += '(?:/.*)?';
  }
  regex += '$';
  return new RegExp(regex);
}

export function matchesScope(relPath, scopeList) {
  if (!Array.isArray(scopeList) || scopeList.length === 0) {
    return false;
  }
  const norm = normalizeGitPath(relPath);
  for (const pattern of scopeList) {
    if (globToRegExp(pattern).test(norm)) {
      return true;
    }
  }
  return false;
}

function scopePrefix(pattern) {
  // A literal path covers itself and its descendants, not similarly named siblings.
  const wildcard = pattern.search(/[*?]/);
  return pattern === '.' ? '' : wildcard < 0 ? `${pattern}/` : pattern.slice(0, wildcard);
}

export function scopesOverlap(a, b) {
  const [left, right] = [a, b].map(s => [...s.readPaths, ...s.writePaths].map(scopePrefix));
  return left.some(x => right.some(y => x.startsWith(y) || y.startsWith(x)));
}

export function isCredentialPath(relPath) {
  const norm = normalizeGitPath(relPath);
  const lowerPath = norm.toLowerCase();
  if (lowerPath === '.aws/credentials' || lowerPath.endsWith('/.aws/credentials')) {
    return true;
  }
  const base = norm.split('/').pop() || '';
  const lower = base.toLowerCase();
  if (CREDENTIAL_BASENAMES.has(lower)) {
    return true;
  }
  if (
    lower.startsWith('.env.') &&
    lower !== '.env.example' &&
    lower !== '.env.sample' &&
    lower !== '.env.template'
  ) {
    return true;
  }
  return CREDENTIAL_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function readRegularFileWithDigest(absPath, allowedRoot = null) {
  if (!existsSync(absPath)) {
    return { exists: false, sha256: null, size: 0, mode: null, buffer: null };
  }
  const stat = lstatSync(absPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    return { exists: true, sha256: null, size: stat.size, mode: stat.mode, nonRegular: true, buffer: null };
  }
  if (allowedRoot) {
    const canonicalBase = realpathSync(allowedRoot);
    const canonicalTarget = realpathSync(absPath);
    if (
      canonicalTarget !== canonicalBase &&
      !canonicalTarget.startsWith(`${canonicalBase}/`) &&
      !canonicalTarget.startsWith(`${canonicalBase}\\`)
    ) {
      return { exists: true, sha256: null, size: stat.size, mode: stat.mode, nonRegular: true, buffer: null };
    }
  }
  const buf = readFileSync(absPath);
  return { exists: true, sha256: sha256Buffer(buf), size: buf.length, mode: stat.mode, buffer: buf };
}

function buildSanitizedGitEnv(extraEnv = null) {
  const sanitized = { ...process.env };
  for (const key of Object.keys(sanitized)) {
    if (key.startsWith('GIT_')) {
      delete sanitized[key];
    }
  }
  sanitized.GIT_CONFIG_NOSYSTEM = '1';
  sanitized.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  sanitized.GIT_TERMINAL_PROMPT = '0';
  return extraEnv ? { ...sanitized, ...extraEnv } : sanitized;
}

function runGit(cwd, args, { env = null, allowFailure = false, binary = false } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: binary ? 'buffer' : 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    env: buildSanitizedGitEnv(env),
    shell: false,
  });
  const status = res.status ?? 1;
  if (status !== 0 && !allowFailure) {
    const errText = Buffer.isBuffer(res.stderr)
      ? res.stderr.toString('utf8')
      : String(res.stderr || '');
    throw new Error(`git ${args.join(' ')} failed (${status}): ${errText.trim()}`);
  }
  return {
    status,
    stdout: res.stdout ?? (binary ? Buffer.alloc(0) : ''),
    stderr: res.stderr ?? (binary ? Buffer.alloc(0) : ''),
  };
}

function parseNulList(raw) {
  if (!raw) {
    return [];
  }
  return raw.split('\0').filter((entry) => entry.length > 0);
}

function parsePorcelainStatusZ(raw) {
  const staged = [];
  const unstaged = [];
  const untracked = [];
  const tokens = raw.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }
    const x = entry[0];
    const y = entry[1];
    const filePath = entry.slice(3);
    if (x === '?' && y === '?') {
      untracked.push(filePath);
      continue;
    }
    if (x !== ' ') {
      staged.push({ status: x, path: filePath });
    }
    if (y !== ' ') {
      unstaged.push({ status: y, path: filePath });
    }
    if (x === 'R' || x === 'C') {
      i += 1;
    }
  }
  return { staged, unstaged, untracked };
}

export function inspectGitRepo(repoDir) {
  const resolved = resolve(repoDir);
  if (!existsSync(resolved)) {
    throw new Error(`Repository path does not exist: ${repoDir}`);
  }
  const topRes = runGit(resolved, ['--no-optional-locks', 'rev-parse', '--show-toplevel']);
  const canonicalRoot = realpathSync(topRes.stdout.trim());
  const branchRes = runGit(canonicalRoot, ['--no-optional-locks', 'rev-parse', '--abbrev-ref', 'HEAD'], {
    allowFailure: true,
  });
  const headRes = runGit(canonicalRoot, ['--no-optional-locks', 'rev-parse', 'HEAD'], {
    allowFailure: true,
  });
  const statusRes = runGit(canonicalRoot, [
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '-z',
    '-uall',
  ]);
  const trackedRes = runGit(canonicalRoot, ['--no-optional-locks', 'ls-files', '-z']);
  const untrackedRes = runGit(canonicalRoot, [
    '--no-optional-locks',
    'ls-files',
    '-z',
    '--others',
    '--exclude-standard',
  ]);

  const parsedStatus = parsePorcelainStatusZ(statusRes.stdout);
  return {
    canonicalRoot,
    branch: branchRes.status === 0 ? branchRes.stdout.trim() : null,
    headCommit: headRes.status === 0 ? headRes.stdout.trim() : null,
    stagedFiles: parsedStatus.staged,
    unstagedFiles: parsedStatus.unstaged,
    untrackedFiles: parsedStatus.untracked,
    trackedPaths: parseNulList(trackedRes.stdout),
    untrackedPaths: parseNulList(untrackedRes.stdout),
  };
}

export function createIsolatedReplica({ sourceInfo, replicaDir, gitDir, scope }) {
  const sourceRoot = sourceInfo.canonicalRoot;
  if (existsSync(replicaDir)) {
    rmSync(replicaDir, { recursive: true, force: true });
  }
  if (gitDir && existsSync(gitDir)) {
    rmSync(gitDir, { recursive: true, force: true });
  }
  ensureDir(replicaDir);
  if (gitDir) {
    ensureDir(gitDir);
  }

  const combinedScope = [...(scope.readPaths || []), ...(scope.writePaths || [])];
  const hasExplicitScope = combinedScope.length > 0;
  const candidatePaths = Array.from(
    new Set([...sourceInfo.trackedPaths, ...sourceInfo.untrackedPaths])
  ).sort();

  const fileDigests = {};
  const copiedFiles = [];

  for (const rel of candidatePaths) {
    const norm = normalizeGitPath(rel);
    if (norm.startsWith('.git/') || norm === '.git' || norm.startsWith('.worktrees/')) {
      continue;
    }
    if (isCredentialPath(norm)) {
      continue;
    }
    if (hasExplicitScope && !matchesScope(norm, combinedScope)) {
      continue;
    }

    const absSrc = join(sourceRoot, norm);
    const readRes = readRegularFileWithDigest(absSrc, sourceRoot);
    if (readRes.nonRegular) {
      continue;
    }
    fileDigests[norm] = {
      exists: readRes.exists,
      sha256: readRes.sha256,
      size: readRes.size,
      mode: readRes.mode,
    };
    if (readRes.exists && readRes.buffer) {
      const absDst = join(replicaDir, norm);
      ensureDir(dirname(absDst));
      writeFileSync(absDst, readRes.buffer, { mode: readRes.mode });
      copiedFiles.push(norm);
    }
  }

  const gitEnv = gitDir ? { GIT_DIR: gitDir, GIT_WORK_TREE: replicaDir } : null;
  runGit(replicaDir, ['init', '--quiet'], { env: gitEnv });
  if (copiedFiles.length > 0) {
    runGit(replicaDir, ['add', '-A', '-f'], { env: gitEnv });
    runGit(
      replicaDir,
      [
        '-c',
        'user.name=audit-controller',
        '-c',
        'user.email=audit-controller@local',
        'commit',
        '--quiet',
        '-m',
        'baseline',
      ],
      { env: gitEnv }
    );
  } else {
    runGit(
      replicaDir,
      [
        '-c',
        'user.name=audit-controller',
        '-c',
        'user.email=audit-controller@local',
        'commit',
        '--quiet',
        '--allow-empty',
        '-m',
        'baseline',
      ],
      { env: gitEnv }
    );
  }

  const baselineCommit = runGit(replicaDir, ['rev-parse', 'HEAD'], { env: gitEnv }).stdout.trim();
  const snapshotDigest = sha256Buffer(
    Buffer.from(`${baselineCommit}:${JSON.stringify(fileDigests)}`, 'utf8')
  );

  return {
    baselineCommit,
    baselineGitDir: gitDir || join(replicaDir, '.git'),
    baselineSnapshotId: `snap-${snapshotDigest.slice(0, 12)}`,
    copiedFiles,
    fileDigests,
  };
}

export function exportDeliverableDiff({ sourceRoot, replicaDir, baseline, scope, tempIndexPath }) {
  const baselineCommit = baseline.baselineCommit;
  const gitDir = baseline.baselineGitDir;
  if (!gitDir || typeof gitDir !== 'string') {
    throw new Error('Missing baselineGitDir in task baseline');
  }
  const resolvedGitDir = resolve(gitDir);
  const resolvedReplicaDir = resolve(replicaDir);
  if (
    resolvedGitDir === resolvedReplicaDir ||
    resolvedGitDir.startsWith(`${resolvedReplicaDir}/`) ||
    resolvedGitDir.startsWith(`${resolvedReplicaDir}\\`)
  ) {
    throw new Error(`Invalid baselineGitDir inside replicaDir: ${gitDir}`);
  }
  const gitEnv = {
    GIT_DIR: resolvedGitDir,
    GIT_WORK_TREE: resolvedReplicaDir,
    GIT_INDEX_FILE: tempIndexPath,
  };
  if (existsSync(tempIndexPath)) {
    unlinkSync(tempIndexPath);
  }

  try {
    const safeGitConfigFlags = ['-c', 'core.fsmonitor=false', '-c', 'diff.external='];
    runGit(replicaDir, [...safeGitConfigFlags, 'read-tree', baselineCommit], { env: gitEnv });
    runGit(replicaDir, [...safeGitConfigFlags, 'add', '-A', '-f'], { env: gitEnv });
    const nameStatusRaw = runGit(
      replicaDir,
      [
        ...safeGitConfigFlags,
        'diff',
        '--cached',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--name-status',
        '-z',
        baselineCommit,
      ],
      { env: gitEnv }
    ).stdout;
    const patchBuffer = runGit(
      replicaDir,
      [
        ...safeGitConfigFlags,
        'diff',
        '--cached',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--binary',
        baselineCommit,
      ],
      { env: gitEnv, binary: true }
    ).stdout;

    const changedFiles = [];
    const tokens = nameStatusRaw.split('\0');
    for (let i = 0; i < tokens.length; i += 2) {
      const status = tokens[i];
      const relPath = tokens[i + 1];
      if (!status || !relPath) {
        continue;
      }
      changedFiles.push({ status, path: normalizeGitPath(relPath) });
    }

    const outOfScopeChanges = [];
    const writeScope = scope.writePaths || [];
    for (const item of changedFiles) {
      if (!matchesScope(item.path, writeScope)) {
        outOfScopeChanges.push(item);
      }
    }

    const conflicts = [];
    const inspectedPaths = new Set(changedFiles.map((c) => c.path));
    for (const relPath of inspectedPaths) {
      const expectedBaseline = baseline.fileDigests?.[relPath] ?? {
        exists: false,
        sha256: null,
      };
      const currentSource = readRegularFileWithDigest(join(sourceRoot, relPath), sourceRoot);
      if (
        currentSource.exists !== expectedBaseline.exists ||
        currentSource.sha256 !== expectedBaseline.sha256
      ) {
        const currentReplica = readRegularFileWithDigest(join(replicaDir, relPath), replicaDir);
        conflicts.push({
          path: relPath,
          reason: 'source_modified_concurrently',
          baselineSha256: expectedBaseline.sha256,
          sourceSha256: currentSource.sha256,
          replicaSha256: currentReplica.sha256,
          sourcePreserved: true,
          replicaPreserved: true,
          overwriteRefused: true,
        });
      }
    }

    const replicaDigest = sha256Buffer(
      Buffer.concat([Buffer.from(`${baseline.baselineSnapshotId}:`, 'utf8'), patchBuffer])
    );
    return {
      changedFiles,
      outOfScopeChanges,
      conflicts,
      hasConflicts: conflicts.length > 0,
      hasOutOfScope: outOfScopeChanges.length > 0,
      safeToApply: conflicts.length === 0 && outOfScopeChanges.length === 0,
      currentSnapshotId:
        changedFiles.length === 0
          ? baseline.baselineSnapshotId
          : `snap-${replicaDigest.slice(0, 12)}`,
      patchBuffer,
      patch: patchBuffer.toString('utf8'),
    };
  } finally {
    if (existsSync(tempIndexPath)) {
      try {
        unlinkSync(tempIndexPath);
      } catch {
        // Ignore cleanup failure for temp index.
      }
    }
  }
}
