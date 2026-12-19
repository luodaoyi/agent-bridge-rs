import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
if (args[0] !== '--run-live' || args.length !== 4) throw Error('Explicit opt-in required: --run-live <binary> <role-models.json> <new-evidence-directory>');
const binary = resolve(args[1]), directory = resolve(args[3]);
const models = JSON.parse(readFileSync(resolve(args[2]), 'utf8'));
for (const role of ['implementer', 'auditor']) assert.ok(typeof models[role] === 'string' && models[role].trim(), `Configured ${role} required`);
mkdirSync(directory);
for (const name of ['runtime', 'pi-sessions', 'repo']) mkdirSync(join(directory, name));
const env = { ...process.env, XDG_RUNTIME_DIR: join(directory, 'runtime'), USERNAME: `host-smoke-${randomUUID()}`,
  USERDOMAIN: 'bridge-test', AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
  PI_CODING_AGENT_SESSION_DIR: join(directory, 'pi-sessions'), AGENT_BRIDGE_AUDIT_STATE_DIR: join(directory, 'state') };
const call = argv => {
  const child = spawnSync(binary, argv, { env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return JSON.parse(child.stdout);
};
const server = spawn(binary, ['__server'], { env, windowsHide: true, stdio: 'ignore' });
const evidence = { startedAt: new Date().toISOString() };
let owned = false, view;
const cli = resolve(import.meta.dirname, 'audit-controller.mjs');
function host(argv) {
  const child = spawnSync(process.execPath, [cli, ...argv], { env, encoding: 'utf8', windowsHide: true, timeout: 300000, killSignal: 'SIGKILL' });
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, true, JSON.stringify(result));
  (evidence.steps ??= []).push(result);
  view = result;
  return result;
}
function step(type) {
  const action = join(directory, `action-${type}.json`);
  writeFileSync(action, JSON.stringify({ type, phase: view.phase, revision: view.revision, snapshotId: view.snapshotId,
    ...(type === 'finish' ? { reason: '核对冻结的正反向行为、源文件、权限和完整审计证据' } : {}) }));
  return host(['continue', '--task-id', view.taskId, '--action', action]);
}
try {
  for (let i = 0; i < 60; i++) {
    try {
      const response = call(['server', 'status']);
      if (response.ok && response.result.value.process_id === server.pid) { owned = true; evidence.runtime = response.result.value; break; }
    } catch {}
    await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(owned);
  assert.equal(realpathSync(evidence.runtime.executable_path), realpathSync(binary));
  const repo = join(directory, 'repo');
  for (const argv of [['init'], ['config', 'user.name', 'Probe'], ['config', 'user.email', 'probe@example.invalid']]) {
    assert.equal(spawnSync('git', argv, { cwd: repo, windowsHide: true }).status, 0);
  }
  const original = "console.log('yes');\n";
  writeFileSync(join(repo, 'app.mjs'), original);
  const config = join(directory, 'config.json');
  writeFileSync(config, JSON.stringify({ goal: 'app.mjs prints yes only for argv valid, otherwise no; keep output newline',
    acceptance: ['preserve valid input', 'reject invalid input'], readPaths: ['app.mjs'], writePaths: ['app.mjs'], bridgeBin: binary,
    roles: Object.fromEntries(['implementer', 'auditor'].map(role => [role, { model: models[role] }])),
    cases: ['valid', 'invalid'].map((input, i) => ({ id: input, requirementId: `AC-${i + 1}`, entry: 'app.mjs', args: [input],
      expect: { stdout: i ? 'no\n' : 'yes\n' } })) }));
  host(['create', '--repo', repo, '--config', config]);
  assert.equal(view.validation.verdict, 'FAILED');
  step('implement');
  assert.equal(view.validation.verdict, 'PASSED');
  step('audit');
  assert.equal(view.pendingItems.length, 0, 'Unexpected findings require host judgment; smoke cannot auto-reject them');
  step('finish');
  assert.equal(view.status, 'PASSED', JSON.stringify(view));
  assert.equal(readFileSync(join(repo, 'app.mjs'), 'utf8'), original);
  assert.equal(call(['list']).result.value.sessions.length, 0);
  evidence.status = 'passed';
} catch (error) { evidence.status = 'failed'; evidence.error = error.stack; process.exitCode = 1; }
finally {
  let stopped = false;
  if (owned) {
    try {
      assert.equal(call(['server', 'stop']).ok, true);
      stopped = true;
    } catch (error) {
      evidence.status = 'failed';
      evidence.cleanupError = error.message;
      process.exitCode = 1;
    }
  }
  if (!stopped && server.exitCode === null) server.kill();
  server.unref();
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(join(directory, 'result.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ status: evidence.status, error: evidence.error, evidence: directory }));
}
