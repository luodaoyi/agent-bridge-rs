import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { checkExperimentPreflight } from './preflight.mjs';

const ARMS = ['A', 'B', 'C'];
const SHA = /^[0-9a-f]{40}$/;
// Git (including Git for Windows) expects its own POSIX-style null path,
// not Node's Win32 device pathname.
const GIT_NULL = '/dev/null';
const CHECKOUT_CONFIG = ['core.autocrlf=false', 'core.eol=lf'];

function runCheckoutGit(root, args, timeout) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  const result = spawnSync('git', [
    '--no-optional-locks', '-c', 'core.fsmonitor=false',
    '-c', `core.attributesFile=${GIT_NULL}`,
    ...CHECKOUT_CONFIG.flatMap(config => ['-c', config]), '-C', root, ...args,
  ], {
    env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: GIT_NULL,
      GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' },
    encoding: 'utf8', timeout, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
  });
  return result;
}

function gitInspect(root, args) {
  const result = runCheckoutGit(root, args, 10000);
  if (result.error || result.status !== 0) throw new Error('git_inspection_failed');
  return result.stdout;
}

// Use a trusted, local baseline repository and an evaluator-owned destination.
// Store the newline policy only in the new clone, not in the source or user config.
export function cloneExperimentCheckout(source, destination) {
  if (![source, destination].every(path => typeof path === 'string' && isAbsolute(path))) {
    throw new Error('invalid_checkout_root');
  }
  const result = runCheckoutGit(source, [
    'clone', '--no-hardlinks', ...CHECKOUT_CONFIG.flatMap(config => ['--config', config]),
    '--', source, destination,
  ]);
  if (result.error || result.status !== 0) throw new Error('git_clone_failed');
}

function directoryIdentity(path) {
  const resolved = realpathSync.native(path);
  const stat = statSync(resolved, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) throw new Error('directory_identity_unavailable');
  return { path: resolved, key: `${stat.dev}:${stat.ino}` };
}

function inspect(rootPath) {
  if (typeof rootPath !== 'string' || !isAbsolute(rootPath)) {
    throw new Error('invalid_checkout_root');
  }
  const root = directoryIdentity(rootPath);
  const state = () => gitInspect(root.path, [
    'rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir',
    '--git-common-dir', 'HEAD', 'HEAD^{tree}',
  ]).replace(/\r?\n$/, '');
  const before = state();
  const [top, gitDir, commonDir, commit, tree, extra] = before.split(/\r?\n/);
  if (extra !== undefined || !SHA.test(commit ?? '') || !SHA.test(tree ?? '')) {
    throw new Error('invalid_checkout_identity');
  }
  if (root.key !== directoryIdentity(top).key) throw new Error('checkout_root_required');
  const metadata = directoryIdentity(gitDir);
  const common = directoryIdentity(commonDir);

  // Assume-unchanged and skip-worktree bits can mask changes from git status.
  const index = gitInspect(root.path, ['ls-files', '-v', '-z']).split('\0');
  if (index.some(entry => /^[a-zS] /.test(entry))) throw new Error('checkout_index_unverified');
  if (gitInspect(root.path, [
    'status', '--porcelain=v1', '-z', '--ignore-submodules=none',
    '--untracked-files=all', '--ignored=matching',
  ])) throw new Error('checkout_not_clean');
  if (state() !== before || root.key !== directoryIdentity(top).key ||
      metadata.key !== directoryIdentity(gitDir).key ||
      common.key !== directoryIdentity(commonDir).key) throw new Error('checkout_changed');

  return { root, metadata, common, commit, tree };
}

function nestedOrEqual(outer, inner) {
  const rel = relative(outer, inner);
  return !isAbsolute(rel) && rel.split(sep)[0] !== '..';
}

// Call only from the evaluator with checkouts it provisioned and trusts.
// No commands are selected from the evidence. Do not add raw Git output,
// environment values, directory paths or internal identities to summaries.
export function checkCheckoutPreflight({ baseline, arms, wallMs, tokenLimit }) {
  const blocked = (...blockers) => ({ mode: 'blocked', policy: null, blockers });
  if (!Array.isArray(arms) || arms.length !== ARMS.length ||
      !ARMS.every(id => arms.filter(arm => arm?.id === id).length === 1)) {
    return blocked('invalid_arms');
  }

  const observed = [];
  const blockers = [];
  for (const arm of arms) {
    try {
      observed.push({ arm, ...inspect(arm.root) });
    } catch (error) {
      const code = ['git_inspection_failed', 'directory_identity_unavailable', 'invalid_checkout_root',
        'invalid_checkout_identity', 'checkout_root_required', 'checkout_index_unverified',
        'checkout_not_clean', 'checkout_changed'].includes(error.message)
        ? error.message : 'checkout_unverified';
      blockers.push(`${arm.id}:${code}`);
    }
  }
  if (blockers.length) return blocked(...blockers);
  for (const [i, a] of observed.entries()) {
    for (const b of observed.slice(i + 1)) {
      if (a.root.key === b.root.key || nestedOrEqual(a.root.path, b.root.path) ||
          nestedOrEqual(b.root.path, a.root.path)) return blocked('checkout_roots_not_distinct');
      if (a.metadata.key === b.metadata.key) return blocked('checkout_git_dirs_not_distinct');
      if (a.common.key === b.common.key) return blocked('checkout_common_dirs_not_distinct');
    }
  }
  if (new Set(observed.map(entry => entry.tree)).size !== 1) return blocked('checkout_trees_differ');

  const result = checkExperimentPreflight({
    baseline, wallMs, tokenLimit,
    arms: observed.map(({ arm, root, commit }) => ({
      ...arm, workspaceId: root.key, baseline: commit,
    })),
  });
  return result.policy ? {
    ...result, checkouts: observed.map(({ arm, commit, tree }) => ({ id: arm.id, commit, tree })),
  } : result;
}
