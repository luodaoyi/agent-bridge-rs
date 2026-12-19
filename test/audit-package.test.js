import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { stageNpmAlias } from '../scripts/stage-npm-alias.mjs';

const root = resolve(import.meta.dirname, '..');
function npm(args, cwd) {
  const cli = process.env.npm_execpath || (process.platform === 'win32'
    ? join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js') : null);
  return execFileSync(cli ? process.execPath : 'npm', cli ? [cli, ...args] : args,
    { cwd, env: { ...process.env, npm_config_cache: join(cwd, '.npm-cache') },
      encoding: 'utf8', windowsHide: true, timeout: 60000 });
}

test('root and staged alias packages install offline and execute frozen behavior validation', t => {
  const temporary = mkdtempSync(join(tmpdir(), 'audit-package-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }));
  for (const name of ['root', 'alias']) {
    const directory = join(temporary, name);
    mkdirSync(directory);
    stageNpmAlias(root, directory);
    cpSync(join(root, name === 'root' ? 'package.json' : 'packages/agent-bridge-rs/package.json'), join(directory, 'package.json'));
    if (name === 'alias') {
      writeFileSync(join(directory, 'scripts', 'audit-controller', 'retired-fixture.mjs'), 'export {};');
      stageNpmAlias(root, directory);
    }
    const packed = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json'], directory));
    assert.ok(!packed[0].files.some(file => file.path === 'scripts/audit-controller/retired-fixture.mjs'));
    const install = join(directory, 'install');
    npm(['install', '--prefix', install, '--offline', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund',
      join(directory, packed[0].filename)], directory);
    const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
    const entry = join(install, 'node_modules', manifest.name, 'bin/audit-controller.mjs');
    const repo = join(directory, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo, windowsHide: true });
    writeFileSync(join(repo, 'app.mjs'), "console.log(process.argv[2]==='valid'?'yes':'no');");
    const config = join(directory, 'config.json');
    writeFileSync(config, JSON.stringify({ goal: 'paired package acceptance', acceptance: ['accept valid', 'reject invalid'],
      readPaths: ['app.mjs'], writePaths: ['app.mjs'], roles: {
        implementer: { model: 'provider/team/implementation' }, auditor: { model: 'provider/team/audit', reasoning: 'low' } },
      cases: ['valid', 'invalid'].map((input, i) => ({ id: input, requirementId: `AC-${i + 1}`, entry: 'app.mjs',
        args: [input], expect: { stdout: i ? 'no\n' : 'yes\n' } })) }));
    const env = { ...process.env, AGENT_BRIDGE_AUDIT_STATE_DIR: join(directory, 'state') };
    const call = args => JSON.parse(execFileSync(process.execPath, [entry, ...args],
      { cwd: directory, env, encoding: 'utf8', windowsHide: true, timeout: 30000 }));
    const created = call(['create', '--repo', repo, '--config', config]);
    assert.equal(created.ok, true);
    assert.equal(created.validation.verdict, 'PASSED');
    assert.equal(created.validation.denominator, 2);
    assert.equal(created.validation.cases, undefined);
    assert.equal(created.reports, undefined);
    assert.equal(typeof created.validation.evidenceId, 'string');

    const task = ['--task-id', created.taskId];
    const shown = call(['show', ...task]);
    assert.equal(shown.snapshotId, created.snapshotId);
    assert.equal(shown.revision, created.revision);
    assert.ok(shown.allowedActions.includes('finish'));
    assert.equal(shown.roots, undefined);
    const detailed = call(['show', ...task, '--full']);
    assert.deepEqual(detailed.allowedActions, shown.allowedActions);
    assert.deepEqual(detailed.validation.cases.map(c => c.status), ['passed', 'passed']);
    assert.deepEqual(detailed.reports, []);

    const action = join(directory, 'finish.json');
    const { phase, revision, snapshotId } = shown;
    writeFileSync(action, JSON.stringify({ type: 'finish', phase, revision, snapshotId, reason: '未执行独立审计' }));
    const finished = call(['continue', ...task, '--action', action]);
    assert.equal(finished.phase, 'terminal');
    assert.equal(finished.status, 'INCOMPLETE', 'package validation alone cannot bypass audit');
    assert.equal(finished.reports, undefined);
    assert.equal(call(['report', ...task]).validation.cases.length, 2);
  }
});
