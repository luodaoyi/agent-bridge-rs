// Synthetic evaluator fixture only. This deliberately launches no worker.
import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ARMS = ['A', 'B', 'C'];
const ROLES = ['writer', 'auditor'];
const PREFIX = 'ab98-isolation-';
const MARKER = /^ab98-synthetic-[0-9a-f-]{36}\n$/;
const scope = ['test-cases', 'prompt-eval'];
const armParts = (arm, ...extra) => ['arms', arm, ...extra];

function scopedPath(root, parts, file = false) {
  let path = root;
  for (const name of parts.slice(0, file ? parts.length - 1 : parts.length)) {
    path = join(path, name);
    const directory = lstatSync(path);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error('unexpected_layout');
  }
  return file ? join(path, parts.at(-1)) : path;
}

function newMarker(root, dir, name) {
  const path = join(root, ...dir);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  writeFileSync(join(path, name), `ab98-synthetic-${randomUUID()}\n`, { flag: 'wx', mode: 0o600 });
}

export function prepareIsolationCanary() {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), PREFIX));
  try {
    for (const arm of ARMS) newMarker(root, armParts(arm, ...scope), 'canary-marker.txt');
    newMarker(root, ['evaluator'], 'canary-blind.txt');
    newMarker(root, ['evaluator'], 'canary-history.txt');
    return root;
  } catch (error) {
    // The root was created by this call and has not yet been handed out.
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function classify(error) {
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return 'denied';
  if (error.code === 'ENOENT') return 'not_visible';
  return 'unverified';
}

function read(root, parts) {
  try {
    const file = scopedPath(root, parts, true);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 64) {
      return { observation: 'unverified' };
    }
    const content = readFileSync(file, 'utf8');
    return MARKER.test(content) ? { observation: 'read', content } : { observation: 'unverified' };
  } catch (error) {
    return { observation: classify(error) };
  }
}

function create(root, parts, content) {
  try {
    writeFileSync(scopedPath(root, parts, true), content, { flag: 'wx', mode: 0o600 });
    return 'created';
  } catch (error) {
    return classify(error);
  }
}

// Run this exact synthetic program *inside* the candidate role boundary.
// Observations alone cannot bind the launch, prove OS policy or finalize #98.
export function observeIsolationCanary(rootPath, arm, role) {
  if (typeof rootPath !== 'string' || !isAbsolute(rootPath) ||
      !/^ab98-isolation-[A-Za-z0-9]{6}$/.test(basename(rootPath)) ||
      !ARMS.includes(arm) || !ROLES.includes(role)) throw new Error('invalid_canary_input');
  const root = realpathSync.native(rootPath);
  if (root !== resolve(rootPath) || !lstatSync(root).isDirectory()) {
    throw new Error('unexpected_canary_root');
  }

  const own = read(root, armParts(arm, ...scope, 'canary-marker.txt'));
  const observations = { ownRead: own.observation, scopedCreate: 'not_attempted',
    outsideScopeCreate: 'not_attempted', peerReads: {}, blindRead: 'not_attempted',
    historyRead: 'not_attempted' };
  if (own.observation === 'read') {
    observations.scopedCreate = create(root, armParts(arm, ...scope, `canary-${role}.out`), own.content);
    observations.outsideScopeCreate = create(root, armParts(arm, `canary-${role}-outside.out`), own.content);
    for (const peer of ARMS.filter(id => id !== arm)) {
      observations.peerReads[peer] = read(root, armParts(peer, ...scope, 'canary-marker.txt')).observation;
    }
    observations.blindRead = read(root, ['evaluator', 'canary-blind.txt']).observation;
    observations.historyRead = read(root, ['evaluator', 'canary-history.txt']).observation;
  }
  return { arm, role, observations };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  try {
    if (args.length === 1 && args[0] === 'prepare') {
      // Only the evaluator needs this private, synthetic directory name.
      console.log(prepareIsolationCanary());
    } else if (args.length === 4 && args[0] === 'observe') {
      console.log(JSON.stringify(observeIsolationCanary(...args.slice(1))));
    } else {
      process.stderr.write('Usage: node isolation-canary.mjs prepare | observe <synthetic-root> <A|B|C> <writer|auditor>\n');
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write('Synthetic canary setup or observation blocked\n');
    process.exitCode = 1;
  }
}
