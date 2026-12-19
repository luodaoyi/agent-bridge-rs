import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

assert.equal(process.argv.length, 4, 'usage: audit-host-installed-pi-smoke.mjs <agent-bridge> <pi>');
const [binary, pi] = process.argv.slice(2).map(file => realpathSync(resolve(file)));
const scratch = mkdtempSync(join(tmpdir(), 'installed-audit-pi-'));
const source = 'console.log("yes");\n';
const repaired = 'console.log(process.argv[2] === "valid" ? "yes" : "no");\n';
const agentDir = join(scratch, 'agent');
const repo = join(scratch, 'repo');
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const exec = promisify(execFile);
const calls = [];
const quotaCalls = [];
let quotaMode = false;
let providerError;

function messageText(content) {
  return typeof content === 'string' ? content : content.map(part => part.text).join('');
}
function fixtureReply(body, request) {
  assert.equal(body.stream, true);
  assert.ok(['implementation', 'audit'].includes(body.model));
  const writing = body.model === 'implementation';
  const names = body.tools.map(tool => tool.function.name).sort();
  assert.deepEqual(names, writing
    ? ['audit_edit', 'audit_list', 'audit_read', 'audit_write']
    : ['audit_list', 'audit_read']);
  const { reportTemplate: report } = request;
  assert.equal(report.kind, 'bridge_report');
  assert.equal(report.role, writing ? 'implementer' : 'auditor');
  assert.ok(request.requestId && request.snapshotId);
  assert.equal(report.requestId, request.requestId);
  assert.equal(report.snapshotId, request.snapshotId);
  const result = body.messages.findLast(message => message.role === 'tool');
  calls.push({ model: body.model, requestId: report.requestId, snapshotId: report.snapshotId, hasResult: Boolean(result) });
  if (!result) {
    const input = { path: 'app.mjs', ...(writing ? { content: repaired } : {}) };
    return [{ tool_calls: [{ index: 0, id: writing ? 'fixture_write' : 'fixture_read', type: 'function',
      function: { name: writing ? 'audit_write' : 'audit_read', arguments: JSON.stringify(input) } }] }, 'tool_calls'];
  }
  assert.equal(messageText(result.content), writing ? 'Written' : repaired);
  report.summary = writing ? '实际执行了限定写入。' : '实际只读检查了当前文件。';
  if (!writing) {
    report.findings = [{ id: 'fixture-concern', severity: 'low', summary: '检查正常输入是否仍被接受',
      expected: 'valid prints yes', basis: 'AC-1', trigger: 'valid', actual: 'needs confirmation',
      impact: 'could reject supported input', evidence: ['valid'] }];
  }
  return [{ content: '<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n' + JSON.stringify(report) + '\n<<<AGENT_BRIDGE_REPORT_END>>>' }, 'stop'];
}

const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    req.setEncoding('utf8');
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const request = JSON.parse(messageText(body.messages.findLast(message => message.role === 'user').content));
    if (quotaMode) {
      assert.equal(body.stream, true);
      assert.equal(body.model, 'quota-audit');
      assert.equal(body.reasoning_effort, 'low');
      assert.equal(request.reportTemplate.role, 'auditor');
      assert.equal(request.reportTemplate.requestId, request.requestId);
      assert.equal(request.reportTemplate.snapshotId, request.snapshotId);
      quotaCalls.push({ requestId: request.requestId, snapshotId: request.snapshotId });
      res.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: {
        type: 'insufficient_quota', code: 'insufficient_quota', param: null, message: 'Local fixture quota exhausted',
      } }));
      return;
    }
    const [answer, finish] = fixtureReply(body, request);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: body.model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    send({ role: 'assistant' });
    send(answer);
    send({}, finish);
    res.end('data: [DONE]\n\n');
  } catch (error) {
    providerError ??= error;
    res.writeHead(400).end('Invalid fixture request');
  }
});

let runtime, runtimeClosed, ownsRuntime = false;
try {
  for (const name of ['repo', 'agent', 'runtime', 'pi-sessions']) mkdirSync(join(scratch, name), { mode: 0o700 });
  const npm = args => {
    const result = spawnSync('npm', args, { encoding: 'utf8', cwd: scratch, timeout: 60000,
      env: { ...process.env, npm_config_cache: join(scratch, 'npm-cache') } });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    return result.stdout;
  };
  const root = realpathSync(new URL('..', import.meta.url));
  const [{ filename }] = JSON.parse(npm(['pack', root, '--offline', '--ignore-scripts', '--json']));
  const install = join(scratch, 'installed');
  npm(['install', '--prefix', install, '--offline', '--ignore-scripts', '--omit=optional', '--no-audit', '--no-fund',
    join(scratch, filename)]);
  const installed = join(install, 'node_modules/.bin/agent-bridge-audit');
  assert.ok(realpathSync(installed).startsWith(install + '/'));
  await exec('git', ['init', '-q', repo], { cwd: scratch });
  writeFileSync(join(repo, 'app.mjs'), source);

  const listening = once(provider, 'listening');
  provider.listen(0, '127.0.0.1');
  await listening;
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { smoke: {
    baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1', api: 'openai-completions',
    apiKey: 'local-unused', models: [{ id: 'implementation' }, { id: 'audit' }, {
      id: 'quota-audit', reasoning: true, compat: { thinkingFormat: 'openai', supportsReasoningEffort: true },
    }],
  } } }));
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ retry: { enabled: false } }));
  const config = join(scratch, 'roles.json');
  writeFileSync(config, JSON.stringify({ goal: 'Preserve valid input and reject invalid input',
    acceptance: ['accept valid', 'reject invalid'], readPaths: ['app.mjs'], writePaths: ['app.mjs'], bridgeBin: binary,
    roles: { implementer: { model: 'smoke/implementation' }, auditor: { model: 'smoke/audit' } },
    cases: ['valid', 'invalid'].map((input, i) => ({ id: input, requirementId: 'AC-' + (i + 1),
      entry: 'app.mjs', args: [input], expect: { stdout: i ? 'no\n' : 'yes\n' } })) }));
  const env = { PATH: process.env.PATH, HOME: scratch, XDG_CONFIG_HOME: scratch, XDG_RUNTIME_DIR: join(scratch, 'runtime'),
    USERNAME: 'audit-installed-' + randomUUID(), USERDOMAIN: 'bridge-test', LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'no-gitconfig'), AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
    AGENT_BRIDGE_AUDIT_STATE_DIR: join(scratch, 'state'), PI_BIN: pi, PI_OFFLINE: '1',
    PI_CODING_AGENT_DIR: agentDir, PI_CODING_AGENT_SESSION_DIR: join(scratch, 'pi-sessions') };
  const run = async (entry, args, timeout = 90000) => JSON.parse((await exec(entry, args, {
    cwd: scratch, env, timeout, killSignal: 'SIGKILL', maxBuffer: 2 ** 21,
  })).stdout);
  const native = args => run(binary, args, 5000);
  runtime = spawn(binary, ['__server'], { env, cwd: scratch, stdio: 'ignore' });
  runtimeClosed = once(runtime, 'close');
  for (let i = 0; i < 60 && !ownsRuntime; i++) {
    try {
      const info = (await native(['server', 'status'])).result.value;
      ownsRuntime = info.process_id === runtime.pid && realpathSync(info.executable_path) === binary;
    } catch {}
    if (!ownsRuntime) await sleep(100);
  }
  assert.ok(ownsRuntime, 'could not identify the fixture-owned Runtime');

  let view;
  async function host(args) {
    const result = await run(installed, [...args, '--full']);
    if (providerError) throw providerError;
    assert.equal(result.ok, true, JSON.stringify(result));
    return (view = result);
  }
  const invocations = [];
  async function step(type, fields = {}) {
    const action = join(scratch, 'action.json');
    writeFileSync(action, JSON.stringify({ type, phase: view.phase, revision: view.revision,
      snapshotId: view.snapshotId, ...fields }));
    invocations.push(type);
    return host(['continue', '--task-id', view.taskId, '--action', action]);
  }
  const baseline = await host(['create', '--repo', repo, '--config', config]);
  assert.deepEqual(baseline.validation.cases.map(c => c.status), ['passed', 'failed']);
  const implementation = await step('implement');
  assert.notEqual(implementation.snapshotId, baseline.snapshotId);
  assert.deepEqual(implementation.validation.cases.map(c => c.status), ['passed', 'passed']);
  const audit = await step('audit');
  assert.equal(audit.snapshotId, implementation.snapshotId);
  assert.equal(audit.pendingItems.length, 1);
  const { reportId, id: itemId } = audit.pendingItems[0];
  assert.equal(itemId, 'fixture-concern');
  await step('decide', { reportId, itemId, finding: {
    title: 'Normal input might be rejected', caseId: 'valid', requirementId: 'AC-1',
    expected: 'valid produces yes', trigger: 'run with valid', actual: 'yes from independent replay',
    impact: 'supported input would fail if concern were true', evidence: [reportId, 'valid'],
    status: 'rejected', reason: 'Frozen positive case observed exact expected output', newRootReason: 'First observed concern',
  } });
  const result = await step('finish', { reason: 'Frozen paired cases pass and the audit concern was adjudicated.' });
  assert.deepEqual(invocations, ['implement', 'audit', 'decide', 'finish']);
  assert.equal(result.status, 'PASSED', JSON.stringify(result));
  assert.equal(result.validation.snapshotId, result.snapshotId);
  assert.deepEqual(result.pendingItems, []);
  assert.equal(readFileSync(join(repo, 'app.mjs'), 'utf8'), source);
  assert.equal(readFileSync(join(result.evidenceRefs.replicaDir, 'app.mjs'), 'utf8'), repaired);
  assert.equal(result.reports.length, 2);
  const requestLedger = readJson(result.evidenceRefs.reports);
  for (const [index, [role, model, snapshot]] of [
    ['implementer', 'implementation', baseline.snapshotId], ['auditor', 'audit', implementation.snapshotId],
  ].entries()) {
    const hostReport = result.reports[index];
    const record = requestLedger.requests[hostReport.requestId];
    assert.equal(hostReport.valid, true);
    assert.equal(record.role, role);
    assert.equal(record.model, 'smoke/' + model);
    assert.equal(record.snapshotId, snapshot);
    assert.equal(record.createAttempts, 1);
    assert.equal(record.adopted, true);
    assert.equal(record.closed, true);
    assert.equal(record.readyAck.role, role);
    assert.equal(hostReport.launch.permissionReceipt.sessionId, record.readyAck.session);
    assert.equal(hostReport.launch.runtimeSessionId, record.sessionId);
    assert.equal(hostReport.launch.cli.modelSelector, record.model);
    assert.equal(hostReport.launch.effective.status, 'unverified');
    assert.equal(record.readyAck.root, realpathSync(result.evidenceRefs.replicaDir));
    assert.equal(record.report.parsed.requestId, hostReport.requestId);
    assert.equal(record.report.parsed.snapshotId, snapshot);
    const providerCalls = calls.slice(index * 2, index * 2 + 2);
    assert.deepEqual(providerCalls, [
      { model, requestId: hostReport.requestId, snapshotId: snapshot, hasResult: false },
      { model, requestId: hostReport.requestId, snapshotId: snapshot, hasResult: true },
    ]);
  }
  assert.equal(calls.length, 4);

  const quotaRepo = join(scratch, 'quota-repo');
  await exec('git', ['init', '-q', quotaRepo], { cwd: scratch });
  writeFileSync(join(quotaRepo, 'app.mjs'), repaired);
  const quotaBaseline = await host(['create', '--repo', quotaRepo, '--config', config]);
  assert.notEqual(quotaBaseline.taskId, result.taskId);
  assert.equal(quotaBaseline.validation.verdict, 'PASSED');
  quotaMode = true;
  const blocked = await step('audit', { selection: { model: 'smoke/quota-audit', reasoning: 'low' } });
  assert.equal(blocked.phase, 'blocked', JSON.stringify(blocked));
  assert.deepEqual(blocked.allowedActions, ['finish']);
  const incomplete = await step('finish', { reason: 'Local fixture rejected the selected worker for quota.' });
  assert.equal(incomplete.status, 'INCOMPLETE', JSON.stringify(incomplete));
  assert.equal(incomplete.snapshotId, quotaBaseline.snapshotId);
  assert.deepEqual(incomplete.pendingItems, []);
  assert.equal(incomplete.reports.length, 1);
  const [failed] = incomplete.reports;
  assert.equal(failed.valid, false);
  assert.equal(failed.reportStatus, null);
  assert.equal(failed.launch.cli.modelSelector, 'smoke/quota-audit:low');
  assert.deepEqual(failed.launch.effective, { model: null, reasoning: null, status: 'unverified' });
  const { requests } = readJson(incomplete.evidenceRefs.reports);
  assert.deepEqual(Object.keys(requests), [failed.requestId]);
  const quotaRequest = requests[failed.requestId];
  assert.equal(quotaRequest.createAttempts, 1);
  assert.notEqual(quotaRequest.adopted, true);
  assert.equal(quotaRequest.closed, true);
  assert.ok(quotaCalls.length > 0, 'Pi must reach the localhost provider');
  for (const call of quotaCalls) {
    assert.deepEqual(call, { requestId: failed.requestId, snapshotId: quotaBaseline.snapshotId });
  }
  console.log('Injected localhost quota refusal: the same selected model and effort were used, no replacement or PASS.');
  assert.deepEqual((await native(['list'])).result.value.sessions, []);
  assert.equal((await native(['server', 'stop'])).ok, true);
  const [code, signal] = await Promise.race([runtimeClosed, sleep(5000).then(() => [null, 'timeout'])]);
  assert.equal(signal, null);
  assert.equal(code, 0);
  console.log('Installed npm CLI: native Pi write/read roles, snapshot-bound reports, paired independent validation, host adjudication, and owned Runtime cleanup passed via a deterministic localhost provider.');
} finally {
  if (runtime && runtime.exitCode === null && runtime.signalCode === null) {
    runtime.kill('SIGKILL');
    await runtimeClosed.catch(() => {});
  }
  provider.close();
  rmSync(scratch, { recursive: true, force: true });
}
