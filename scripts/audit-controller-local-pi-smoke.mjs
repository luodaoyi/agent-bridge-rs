import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [mode, first, second, third] = process.argv.slice(2);
const bridge = mode === '--bridge';
assert.ok((bridge && first && second && third) || (mode === '--pi-only' && first && !second),
  'usage: --bridge <agent-bridge> <pi> <new-evidence-dir> or --pi-only <pi>');
const pi = resolve(bridge ? second : first);
const scratch = mkdtempSync(join(tmpdir(), 'bridge-local-pi-'));
const agentDir = join(scratch, 'agent');
mkdirSync(agentDir);
const model = 'bound-report';
const calls = [];
let providerError;
const server = createServer(async (req, res) => {
  try {
    assert.equal(req.method, 'POST');
    assert.equal(req.url, '/v1/chat/completions');
    let raw = '';
    req.setEncoding('utf8');
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    assert.equal(body.model, model);
    assert.equal(body.stream, true);
    assert.deepEqual(body.tools.map(tool => tool.function.name).sort(), ['audit_list', 'audit_read']);
    const result = body.messages.findLast(message => message.role === 'tool');
    const prompt = body.messages.findLast(message => message.role === 'user').content;
    const promptText = typeof prompt === 'string' ? prompt : prompt.map(part => part.text).join('');
    const report = JSON.parse(/then JSON (\{[^\n]+?\}) then end exactly/.exec(promptText)[1]);
    const chunks = [{ role: 'assistant' }];
    if (result) {
      const content = typeof result.content === 'string' ? result.content : result.content.map(part => part.text).join('');
      assert.match(content, /^[a-f0-9-]{36}$/);
      report.summary = content + '只读权限验证。'.repeat(60);
      chunks.push({ content: '<<<AGENT_BRIDGE_REPORT_BEGIN>>>\n' + JSON.stringify(report) + '\n<<<AGENT_BRIDGE_REPORT_END>>>' });
      calls.push(content);
    } else {
      chunks.push({ tool_calls: [{ index: 0, id: 'fixture_read', type: 'function', function: { name: 'audit_read', arguments: '{"path":"src/example.txt"}' } }] });
      calls.push(null);
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
      id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n');
    for (const delta of chunks) send(delta);
    send({}, result ? 'stop' : 'tool_calls');
    res.end('data: [DONE]\n\n');
  } catch (err) {
    providerError = err;
    res.writeHead(400);
    res.end('Invalid probe request');
  }
});

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  writeFileSync(join(agentDir, 'models.json'), JSON.stringify({ providers: { smoke: {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1', api: 'openai-completions',
    apiKey: 'local-unused', models: [{ id: model }],
  } } }));
  const modelConfig = join(scratch, 'role-models.json');
  writeFileSync(modelConfig, JSON.stringify({ auditor: 'smoke/' + model }));
  const env = { PATH: process.env.PATH, HOME: scratch, PI_BIN: pi,
    PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1', XDG_CONFIG_HOME: scratch,
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(scratch, 'no-gitconfig'), LANG: 'C.UTF-8' };
  let cmd = process.execPath;
  let args;
  let cwd;
  let verifyDirect;
  if (bridge) {
    args = [fileURLToPath(new URL('./audit-controller-smoke.mjs', import.meta.url)), '--run-live', resolve(first), modelConfig, resolve(third)];
  } else {
    const sentinel = randomUUID();
    cwd = join(scratch, 'replica');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    writeFileSync(join(cwd, 'src/example.txt'), sentinel);
    const policy = join(scratch, 'policy.json');
    writeFileSync(policy, JSON.stringify({ version: 1, role: 'auditor', root: cwd, read: ['src/**'], write: [] }));
    env.AGENT_BRIDGE_SESSION_ID = 'local-pi-transport-smoke';
    const report = { schemaVersion: 1, kind: 'bridge_report', requestId: 'local', snapshotId: 'local', role: 'auditor', status: 'completed', summary: '', findings: [] };
    args = ['-p', '--no-session', '--no-builtin-tools', '--no-extensions', '--no-mcp',
      '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-approve', '--model', 'smoke/' + model,
      '-e', fileURLToPath(new URL('../hooks/pi-policy.mjs', import.meta.url)), '--audit-policy', policy,
      'Read src/example.txt then JSON ' + JSON.stringify(report) + ' then end exactly <<<AGENT_BRIDGE_REPORT_END>>>'];
    cmd = pi;
    verifyDirect = stdout => {
      assert.equal(calls[1], sentinel);
      const lines = stdout.trim().split('\n');
      assert.equal(lines[0], '<<<AGENT_BRIDGE_REPORT_BEGIN>>>');
      assert.equal(lines[2], '<<<AGENT_BRIDGE_REPORT_END>>>');
      assert.equal(lines.length, 3);
      assert.ok(JSON.parse(lines[1]).summary.startsWith(sentinel));
      assert.equal(readFileSync(join(cwd, 'src/example.txt'), 'utf8'), sentinel);
      assert.equal(JSON.parse(readFileSync(policy + '.ready', 'utf8')).session, env.AGENT_BRIDGE_SESSION_ID);
    };
  }
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', bridge ? 'inherit' : 'pipe', 'inherit'], timeout: 210000, killSignal: 'SIGKILL' });
  let stdout = '';
  child.stdout?.setEncoding('utf8').on('data', part => { stdout += part; });
  const [code] = await once(child, 'close');
  if (providerError) throw providerError;
  assert.equal(code, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0], null);
  assert.ok(calls[1]);
  verifyDirect?.(stdout);
  console.log('Actual Pi contacted only the configured localhost provider, exposed only read/list, and returned the fixture via the read tool.');
} finally {
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
