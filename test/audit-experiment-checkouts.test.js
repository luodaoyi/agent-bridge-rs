import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkCheckoutPreflight, cloneExperimentCheckout } from '../scripts/audit-experiment/checkouts.mjs';

function git(root, ...args) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  const out = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', env });
  assert.equal(out.status, 0, out.error?.message ?? out.stderr);
  return out.stdout.trim();
}

function withCheckouts(fn, { userGitConfig } = {}) {
  const temp = mkdtempSync(join(tmpdir(), 'ab-checkout-test-'));
  try {
    const source = join(temp, 'source');
    mkdirSync(source);
    git(source, 'init');
    writeFileSync(join(source, 'tracked.txt'), 'baseline\n');
    writeFileSync(join(source, '.gitignore'), 'ignored.txt\n');
    git(source, 'add', 'tracked.txt', '.gitignore');
    git(source, '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '-m', 'synthetic original');
    const baseline = git(source, 'rev-parse', 'HEAD');
    const tree = git(source, 'rev-parse', 'HEAD^{tree}');
    const previousConfig = process.env.GIT_CONFIG_GLOBAL;
    if (userGitConfig) {
      const global = join(temp, 'fixture-user.gitconfig');
      writeFileSync(global, userGitConfig);
      process.env.GIT_CONFIG_GLOBAL = global;
    }
    try {
      const arms = ['A', 'B', 'C'].map(id => {
        const root = join(temp, id);
        cloneExperimentCheckout(source, root);
        return {
          id, root,
          // These declarations must not be trusted by the Git preflight.
          workspaceId: 'same-declared-id', baseline: 'b'.repeat(40),
          canaries: {
            writerOwnWriteAllowed: true,
            writerOutOfScopeWriteDenied: true,
            auditorOwnReadAllowed: true,
            auditorWriteDenied: true,
            blindReadDenied: true,
            historicalReportReadDenied: true,
            otherArmsReadDenied: ['A', 'B', 'C'].filter(other => other !== id),
          },
        };
      });
      return fn({ temp, baseline, tree, arms, wallMs: 100, tokenLimit: null });
    } finally {
      if (previousConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = previousConfig;
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

test('uses actual clean Git HEAD/tree and publishes neither paths nor Git identities', () => {
  withCheckouts(fixture => {
    const { temp, baseline, tree, arms, wallMs, tokenLimit } = fixture;
    const result = checkCheckoutPreflight({ baseline, arms, wallMs, tokenLimit });
    assert.equal(result.mode, 'exploratory');
    assert.deepEqual(result.checkouts, ['A', 'B', 'C'].map(id => ({ id, commit: baseline, tree })));
    assert.ok(!JSON.stringify(result).includes(temp));
    assert.ok(!JSON.stringify(result).includes('workspaceId'));
    assert.deepEqual(checkCheckoutPreflight({ baseline, arms, wallMs }).blockers, ['invalid_token_limit']);
    assert.deepEqual(checkCheckoutPreflight({ arms, wallMs, tokenLimit, baseline: 'a'.repeat(40) }).blockers,
      ['A:baseline_mismatch', 'B:baseline_mismatch', 'C:baseline_mismatch']);
  });
});

test('refuses dirty, untracked and ignored files and masked index entries', () => {
  withCheckouts(fixture => {
    const { arms } = fixture;
    writeFileSync(join(arms[0].root, 'tracked.txt'), 'modified\n');
    writeFileSync(join(arms[1].root, 'new.txt'), 'untracked\n');
    writeFileSync(join(arms[2].root, 'ignored.txt'), 'ignored\n');
    assert.deepEqual(checkCheckoutPreflight(fixture).blockers,
      ['A:checkout_not_clean', 'B:checkout_not_clean', 'C:checkout_not_clean']);
    git(arms[0].root, 'update-index', '--assume-unchanged', 'tracked.txt');
    assert.equal(checkCheckoutPreflight(fixture).blockers[0], 'A:checkout_index_unverified');
  });
});

test('rejects reused worktrees and Git-directory aliases', () => {
  withCheckouts(fixture => {
    const { arms } = fixture;
    const checkoutC = arms[2].root;
    arms[2].root = arms[0].root;
    assert.deepEqual(checkCheckoutPreflight(fixture).blockers, ['checkout_roots_not_distinct']);
    arms[2].root = checkoutC;
    const gitDir = join(checkoutC, '.git');
    rmSync(gitDir, { recursive: true });
    writeFileSync(gitDir, `gitdir: ${join(arms[0].root, '.git').split('\\').join('/')}\n`);
    assert.deepEqual(checkCheckoutPreflight(fixture).blockers, ['checkout_git_dirs_not_distinct']);
  });
});

test('rejects a linked worktree with the same common Git directory and strips ambient Git overrides', () => {
  withCheckouts(fixture => {
    const { arms, temp, baseline } = fixture;
    const original = arms[2].root;
    const linked = join(temp, 'linked');
    git(arms[0].root, 'worktree', 'add', '--detach', linked, baseline);
    arms[2].root = linked;
    assert.deepEqual(checkCheckoutPreflight(fixture).blockers, ['checkout_common_dirs_not_distinct']);
    arms[2].root = original;

    const overrides = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];
    const saved = overrides.map(name => process.env[name]);
    try {
      for (const name of overrides) process.env[name] = join(temp, 'invalid');
      assert.equal(checkCheckoutPreflight(fixture).mode, 'exploratory');
    } finally {
      for (const [i, name] of overrides.entries()) {
        if (saved[i] === undefined) delete process.env[name];
        else process.env[name] = saved[i];
      }
    }
  });
});


test('clone and inspection share LF policy without reading user Git config or hiding edits', () => {
  withCheckouts(fixture => {
    for (const { root } of fixture.arms) {
      assert.equal(git(root, 'config', '--local', 'core.autocrlf'), 'false');
      assert.equal(readFileSync(join(root, 'tracked.txt'), 'utf8'), 'baseline\n');
      assert.equal(readFileSync(join(root, '.gitignore'), 'utf8'), 'ignored.txt\n');
    }
    assert.equal(checkCheckoutPreflight(fixture).mode, 'exploratory');
    writeFileSync(join(fixture.arms[0].root, 'tracked.txt'), 'dirty\r\n');
    assert.deepEqual(checkCheckoutPreflight(fixture).blockers, ['A:checkout_not_clean']);
  }, { userGitConfig: '[core]\nautocrlf = true\n' });
});
