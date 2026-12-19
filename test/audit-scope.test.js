import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTask } from '../scripts/audit-controller/tasks.mjs';

test('intersecting globs require a task decision, disjoint path scopes still admit work', t => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repoDir = join(dir, 'repo'), stateDir = join(dir, 'state');
  for (const path of ['src/foo', 'src-other']) {
    mkdirSync(join(repoDir, path), { recursive: true });
    writeFileSync(join(repoDir, path, 'sample.js'), 'export {};\n');
  }
  execFileSync('git', ['init', '-q'], { cwd: repoDir, windowsHide: true });
  const create = (goal, pattern) => createTask({ repoDir, stateDir, title: goal, goal,
    acceptance: ['check fixture'], readPaths: [pattern], writePaths: [pattern] });

  const first = create('first goal', 'src/**/*.js');
  assert.equal(first.ok, true, JSON.stringify(first));
  const overlap = create('changed goal', 'src/foo/**');
  assert.equal(overlap.errorCode, 'AMBIGUOUS_ACTIVE_TASK');
  assert.equal(overlap.taskId, first.taskId);
  const disjoint = create('separate goal', 'src-other/**');
  assert.equal(disjoint.ok, true, JSON.stringify(disjoint));
  assert.notEqual(disjoint.taskId, first.taskId);
});
