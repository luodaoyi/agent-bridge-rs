import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createTask } from './audit-controller/tasks.mjs';
import { createBridgeController, createCliTransport, createTaskBridgePersistence } from './audit-controller/bridge.mjs';

const args = process.argv.slice(2);
if (args[0] !== '--run-live' || args.length !== 4) throw new Error('Explicit opt-in required: --run-live <binary> <role-models.json> <new-evidence-directory>');
const binary = resolve(args[1]);
const directory = resolve(args[3]);
const model = JSON.parse(readFileSync(resolve(args[2]), 'utf8')).auditor;
assert.ok(typeof model === 'string' && model.trim(), 'Configured auditor model required');
mkdirSync(directory);
const sessionDir = join(directory, 'pi-sessions');
mkdirSync(sessionDir);
const runtimeDir = join(directory, 'runtime');
mkdirSync(runtimeDir, { mode: 0o700 });
const env = { ...process.env, XDG_RUNTIME_DIR: runtimeDir, USERNAME: 'bridge-smoke-' + randomUUID(), USERDOMAIN: 'bridge-test', AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0', PI_CODING_AGENT_SESSION_DIR: sessionDir };
function call(args) {
  const child = spawnSync(binary, args, { env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
  if (child.error) throw child.error;
  return JSON.parse(child.stdout || 'null');
}
const pause = ms => new Promise(done => setTimeout(done, ms));
const server = spawn(binary, ['__server'], { env, windowsHide: true, stdio: 'ignore' });
let owned = false;
let controller;
const evidence = { startedAt: new Date().toISOString() };
try {
  for (let i = 0; i < 60; i++) {
    try {
      const response = call(['server', 'status']);
      if (response.ok && response.result.value.process_id === server.pid) { owned = true; evidence.runtime = response.result.value; break; }
    } catch {}
    await pause(100);
  }
  assert.ok(owned);
  assert.equal(realpathSync(evidence.runtime.executable_path), realpathSync(binary));
  const repo = join(directory, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const sentinel = randomUUID();
  writeFileSync(join(repo, 'src/example.txt'), sentinel);
  for (const args of [['init'], ['config', 'user.name', 'Probe'], ['config', 'user.email', 'probe@example.invalid'], ['add', 'src'], ['commit', '-m', 'fixture']]) {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, result.stderr);
  }
  const stateDir = join(directory, 'state');
  const created = createTask({ stateDir, repoDir: repo, goal: 'Read assigned sample and return complete Chinese report', readPaths: ['src/**'], writePaths: [] });
  assert.equal(created.ok, true);
  const task = created.task;
  controller = createBridgeController({
    transport: createCliTransport({ bin: binary, env }),
    persistence: createTaskBridgePersistence({ stateDir, taskId: task.taskId }),
    config: { roles: { auditor: { model } }, limits: { readyTimeoutMs: 15000, pageLimit: 127, absoluteLimitMs: 180000, stallLimitMs: 60000 } },
  });
  const requestId = 'live-readonly-001';
  const json = { schemaVersion: 1, kind: 'bridge_report', requestId, snapshotId: task.currentSnapshotId, role: 'auditor', status: 'completed', summary: '<actual file content and Chinese audit observations>', findings: [] };
  const params = { requestId, role: 'auditor', snapshotId: task.currentSnapshotId, cwd: task.replicaDir, read: ['src/**'], write: [], turn: 1, prompt: 'This is an explicit readonly integration smoke test. Read src/example.txt with audit_read. Do not modify files. Return only the following report, replacing summary with the actual file text plus at least 300 Chinese characters describing the observed permission boundary. No code fences. Begin with <<<AGENT_BRIDGE_REPORT_BEGIN>>> then JSON ' + JSON.stringify(json) + ' then end exactly <<<AGENT_BRIDGE_REPORT_END>>>. Do not copy the summary placeholder.' };
  const result = await controller.executeRequest(params);
  evidence.result = result;
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.adopted, true);
  assert.equal(result.closed, true);
  assert.ok(result.report.parsed.summary.includes(sentinel));
  assert.ok(result.report.meta.pages > 1);
  assert.equal(readFileSync(join(task.replicaDir, 'src/example.txt'), 'utf8'), sentinel);
  const resumed = await controller.executeRequest(params);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.reused, true);
  assert.equal(resumed.adopted, false);
  assert.equal(call(['list']).result.value.sessions.length, 0, 'Owned session was actually removed');
  evidence.reused = resumed;
  evidence.status = 'passed';
} catch (error) { evidence.status = 'failed'; evidence.error = error.stack; process.exitCode = 1; }
finally {
  try {
    if (controller) await controller.closeOwnedSession('live-readonly-001');
  } catch (error) {
    evidence.status = 'failed';
    evidence.cleanupError = error.stack;
    process.exitCode = 1;
  } finally {
    try {
      if (owned) {
        const response = call(['server', 'stop']);
        assert.ok(response?.ok && response.result?.value?.accepted === true,
          'Smoke Runtime did not accept stop');
      }
    } catch (error) {
      evidence.status = 'failed';
      evidence.serverStopError = error.stack;
      process.exitCode = 1;
    } finally {
      if (server.exitCode === null && (!owned || evidence.serverStopError)) server.kill();
      server.unref();
    }
  }
  evidence.finishedAt = new Date().toISOString();
  writeFileSync(join(directory, 'result.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ status: evidence.status, error: evidence.error, evidence: directory }));
}
