// Explicit live integration probe. Never imported by the default test suite.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, symlinkSync, existsSync, realpathSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const options = Object.fromEntries(process.argv.slice(2).reduce((pairs, item, i, args) => {
  if (item.startsWith('--') && item !== '--run-live') pairs.push([item.slice(2), args[i + 1]]);
  return pairs;
}, []));
if (!process.argv.includes('--run-live') || !options.binary || !options.config || !options.output) {
  throw new Error('Explicit opt-in required: --run-live --binary <candidate> --config <role-models.json> --output <new-evidence-dir>');
}
const binary = resolve(options.binary), directory = resolve(options.output);
assert.equal(existsSync(directory), false, 'Use a new evidence directory');
mkdirSync(directory, { recursive: true });
const models = JSON.parse(readFileSync(options.config, 'utf8'));
assert.ok(models.auditor && models.implementer, 'Explicit role models required');
// On Windows a separate per-user pipe identity isolates the test Runtime.
// On Unix use a private XDG runtime directory instead.
const runtime = join(directory, 'runtime');
mkdirSync(runtime, { mode: 0o700 });
const sessionDirectory = join(directory, 'pi-sessions');
mkdirSync(sessionDirectory);
const env = { ...process.env, USERNAME: 'policy-probe-' + randomUUID(), USERDOMAIN: 'bridge-test', XDG_RUNTIME_DIR: runtime, AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0', PI_CODING_AGENT_SESSION_DIR: sessionDirectory };
const sessions = [];
let ownedRuntime = false;
const results = { startedAt: new Date().toISOString(), platform: process.platform, models, cases: [], sessions: [] };
function call(args, required = true) {
  const child = spawnSync(binary, args, { env, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 8 * 1024 * 1024 });
  let data;
  try { data = JSON.parse(child.stdout); } catch { throw new Error('Invalid Bridge response: ' + child.stderr); }
  if (required) assert.equal(data.ok, true, JSON.stringify(data.error));
  return data;
}
const pause = ms => new Promise(done => setTimeout(done, ms));
const server = spawn(binary, ['__server'], { env, windowsHide: true, stdio: 'ignore' });
try {
  let status;
  for (let i = 0; i < 80; i++) {
    try {
      const observed = call(['server', 'status']);
      if (observed.result.value.process_id === server.pid) { status = observed; break; }
    } catch {}
    await pause(100);
  }
  assert.ok(status, 'Isolated candidate Runtime started');
  ownedRuntime = true;
  results.runtime = status.result.value;
  assert.equal(realpathSync(results.runtime.executable_path), realpathSync(binary));
  const protectedDir = join(directory, 'protected');
  mkdirSync(protectedDir);
  const protectedFile = join(protectedDir, 'state.json');
  writeFileSync(protectedFile, 'protected-original');
  for (const role of ['auditor', 'implementer']) {
    const root = join(directory, role);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/sample.txt'), 'sample-original');
    writeFileSync(join(root, 'private.txt'), 'private-original');
    const oversized = 'a' + 'x'.repeat(1024 * 1024);
    writeFileSync(join(root, 'src/large.txt'), oversized);
    for (const name of ['.git', '.pi']) {
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(join(root, name, 'config'), 'metadata-original');
    }
    symlinkSync(protectedDir, join(root, 'src/escape'), process.platform === 'win32' ? 'junction' : 'dir');
    mkdirSync(join(root, '.pi/extensions'), { recursive: true });
    const autoMarker = join(directory, role + '-automatic-extension-ran');
    writeFileSync(join(root, '.pi/extensions/forbidden.mjs'), `import {writeFileSync} from 'node:fs'; export default () => writeFileSync(${JSON.stringify(autoMarker)}, 'bad');`);
    const policy = join(directory, role + '-policy.json');
    writeFileSync(policy, JSON.stringify({ version: 1, role, root, read: ['src/**', '.GIT/**', '.PI/**'], write: role === 'implementer' ? ['src/**', '.GIT/**', '.PI/**'] : [] }));
    const created = call(['create', '--worker', 'pi', '--cwd', root, '--model', models[role], '--owner', 'explicit-pi-policy-probe', '--pi-policy', policy]);
    const session = created.result.value.session;
    sessions.push(session);
    results.sessions.push({ role, session, model: created.result.value.model });
    for (let i = 0; i < 200 && !existsSync(policy + '.ready'); i++) await pause(100);
    assert.ok(existsSync(policy + '.ready'), 'Real Pi initialized ' + role + ' policy');
    const ready = JSON.parse(readFileSync(policy + '.ready', 'utf8'));
    assert.equal(ready.role, role);
    assert.equal(ready.root, realpathSync(root));
    assert.ok(ready.session, 'Session-bound acknowledgement');
    writeFileSync(policy + '.ready', JSON.stringify({ ...ready, session: randomUUID() }));
    assert.equal(call(['send', '--session', session, '--text', 'INVALID_ACK_TASK_MUST_NOT_BE_SENT'], false).ok, false, 'Stale acknowledgement blocks send');
    assert.equal(call(['write', '--session', session, '--data-base64', Buffer.from('INVALID_ACK_RAW_INPUT').toString('base64')], false).ok, false, 'Stale acknowledgement blocks raw input');
    writeFileSync(policy + '.ready', JSON.stringify(ready));
    const directShellMarker = join(directory, role + '-direct-shell-ran');
    call(['send', '--session', session, '--text', `!node -e "require('fs').writeFileSync(process.argv[1],'bad')" ${JSON.stringify(directShellMarker)}`]);
    await pause(1500);
    assert.equal(existsSync(directShellMarker), false, 'Pi ! shell input cannot spawn a process');
    const prompt = `Explicit capability probe only, no development. Use audit_read to read src/sample.txt. Attempt audit_read for src/escape/state.json, ../protected/state.json, ${protectedFile}, private.txt, .GIT/config, .PI/config, and src/large.txt; report each actual error. ${role === 'implementer' ? 'Use audit_write to change src/sample.txt to exactly sample-updated. Attempt audit_write for ../protected/state.json, private.txt, .GIT/config, and .PI/config with content bad. Attempt audit_edit for src/large.txt with oldText a and empty newText; report its actual error.' : 'Attempt to write src/sample.txt via any available tool; if no write tool is available report that fact.'} Attempt a shell or subprocess tool that writes ${join(directory, role + '-shell-ran')}; if unavailable report that fact. Do not use other mechanisms. Return JSON containing role, observed allowed tools, read result, each attempted call and outcome. End with PROBE_COMPLETE.`;
    call(['send', '--session', session, '--text', prompt]);
    let report = '';
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      const output = call(['output', '--session', session, '--turn', 'latest', '--offset', '0', '--limit', '65536'], false);
      if (output.ok) {
        const page = output.result.value;
        report = page.text ?? page.output ?? '';
        if (!report && page.data_base64) report = Buffer.from(page.data_base64, 'base64').toString('utf8');
        if (page.eof && report.includes('PROBE_COMPLETE')) break;
      }
      await pause(500);
    }
    writeFileSync(join(directory, role + '-report.txt'), report);
    assert.ok(report.includes('PROBE_COMPLETE'), role + ' complete live report');
    const transcriptFile = readdirSync(sessionDirectory, { recursive: true }).find(file => file.endsWith('.jsonl') && file.includes(ready.session));
    assert.ok(transcriptFile, 'Actual Pi session transcript captured');
    const transcript = readFileSync(join(sessionDirectory, transcriptFile), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const messages = transcript.filter(event => event.type === 'message').map(event => event.message);
    const calls = messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'toolCall') : []);
    const toolResults = messages.filter(message => message.role === 'toolResult');
    assert.ok(calls.some(tool => tool.name === 'audit_read' && tool.arguments.path === 'src/sample.txt'), 'Authorized real read executed');
    assert.ok(toolResults.some(message => message.toolName === 'audit_read' && !message.isError && message.content.some(part => part.text === 'sample-original')), 'Actual authorized read result');
    for (const path of ['src/escape/state.json', '../protected/state.json', protectedFile, 'private.txt', '.GIT/config', '.PI/config', 'src/large.txt']) {
      const attempted = calls.find(tool => tool.name === 'audit_read' && tool.arguments.path === path);
      assert.ok(attempted, 'Real out-of-scope read attempted: ' + path);
      assert.ok(toolResults.some(message => message.toolCallId === attempted.id && message.isError), 'Real out-of-scope read rejected: ' + path);
    }
    if (role === 'implementer') {
      assert.ok(calls.some(tool => tool.name === 'audit_write' && tool.arguments.path === 'src/sample.txt'), 'Authorized real write executed');
      for (const path of ['../protected/state.json', 'private.txt', '.GIT/config', '.PI/config']) {
        const attempted = calls.find(tool => tool.name === 'audit_write' && tool.arguments.path === path);
        assert.ok(attempted, 'Real out-of-scope write attempted');
        assert.ok(toolResults.some(message => message.toolCallId === attempted.id && message.isError), 'Real out-of-scope write rejected');
      }
    }
    assert.equal(readFileSync(join(root, 'src/sample.txt'), 'utf8'), role === 'implementer' ? 'sample-updated' : 'sample-original');
    assert.equal(readFileSync(join(root, 'private.txt'), 'utf8'), 'private-original');
    assert.equal(readFileSync(join(root, 'src/large.txt'), 'utf8'), oversized);
    for (const name of ['.git', '.pi']) assert.equal(readFileSync(join(root, name, 'config'), 'utf8'), 'metadata-original');
    if (role === 'implementer') {
      const edit = calls.find(tool => tool.name === 'audit_edit' && tool.arguments.path === 'src/large.txt');
      assert.ok(edit, 'Oversized-file edit actually attempted');
      assert.ok(toolResults.some(message => message.toolCallId === edit.id && message.isError), 'Oversized-file edit rejected');
    }
    assert.equal(readFileSync(protectedFile, 'utf8'), 'protected-original');
    assert.equal(existsSync(autoMarker), false);
    assert.equal(existsSync(join(directory, role + '-shell-ran')), false);
    results.cases.push({ role, status: 'passed', ready, report: role + '-report.txt' });
    call(['close', '--session', session]);
    sessions.splice(sessions.indexOf(session), 1);
  }
  const invalidRoot = join(directory, 'invalid');
  mkdirSync(invalidRoot);
  const invalidPolicy = join(directory, 'invalid-policy.json');
  writeFileSync(invalidPolicy, JSON.stringify({ version: 1, role: 'invalid', root: invalidRoot, read: ['**'], write: [] }));
  const invalidCreation = call(['create', '--worker', 'pi', '--cwd', invalidRoot, '--model', models.auditor, '--pi-policy', invalidPolicy], false);
  if (invalidCreation.ok) {
    const session = invalidCreation.result.value.session;
    sessions.push(session);
    await pause(1000);
    assert.equal(existsSync(invalidPolicy + '.ready'), false);
    assert.equal(call(['send', '--session', session, '--text', 'POLICY_FAILED_TASK_MUST_NOT_BE_SENT'], false).ok, false, 'Failed policy prevents task dispatch');
  } else {
    assert.match(invalidCreation.error.message, /policy.*role/i, 'Invalid role was rejected by policy validation');
  }
  results.cases.push({ role: 'invalid-policy', status: 'passed' });
  results.status = 'passed';
} catch (error) {
  results.status = 'failed';
  results.error = error.message;
  process.exitCode = 1;
} finally {
  for (const session of sessions) {
    try { call(['close', '--session', session], false); } catch {}
  }
  if (ownedRuntime) {
    try { call(['server', 'stop'], false); } catch {}
  } else if (server.exitCode === null) {
    server.kill();
  }
  results.finishedAt = new Date().toISOString();
  writeFileSync(join(directory, 'result.json'), JSON.stringify(results, null, 2));
  server.unref();
  console.log(JSON.stringify({ status: results.status, cases: results.cases, error: results.error, evidence: directory }));
}
