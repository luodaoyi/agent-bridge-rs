import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, linkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import restrictedTools, { loadPolicy, operate } from '../hooks/pi-policy.mjs';

function fixture(t, role = 'implementer') {
  const dir = mkdtempSync(join(tmpdir(), 'pi-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'replica');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src/main.js'), 'return 1;');
  writeFileSync(join(root, 'private.txt'), 'private');
  const file = join(dir, 'policy.json');
  const data = { version: 1, role, root, read: ['src/**'], write: role === 'auditor' ? [] : ['src/**'] };
  writeFileSync(file, JSON.stringify(data));
  return { dir, root, file, data, policy: loadPolicy(file, root) };
}

test('authorized read, exact edit and new file write run real filesystem operations', t => {
  const { policy, root } = fixture(t);
  assert.equal(operate(policy, 'read', { path: 'src/main.js' }), 'return 1;');
  operate(policy, 'edit', { path: 'src/main.js', oldText: '1', newText: '2' });
  assert.equal(readFileSync(join(root, 'src/main.js'), 'utf8'), 'return 2;');
  operate(policy, 'write', { path: 'src/nested/new.js', content: 'hello' });
  assert.deepEqual(operate(policy, 'list', {}).sort(), ['src/main.js', 'src/nested/new.js']);
  assert.throws(() => operate(policy, 'edit', { path: 'src/main.js', oldText: 'missing', newText: 'oops' }));
  assert.equal(readFileSync(join(root, 'src/main.js'), 'utf8'), 'return 2;');
});

test('auditor cannot write, invoke shell or access files outside assigned scope', t => {
  const { policy, dir, root } = fixture(t, 'auditor');
  const outside = join(dir, 'state.json');
  writeFileSync(outside, 'protected');
  for (const path of ['src/main.js', '../state.json', outside, 'src/../../state.json', 'src/evil:stream', '.pi/config', 'src/../private.txt']) {
    assert.throws(() => operate(policy, 'write', { path, content: 'oops' }));
  }
  assert.throws(() => operate(policy, 'read', { path: 'private.txt' }));
  assert.throws(() => operate(policy, 'bash', { command: 'echo evil' }));
  assert.equal(operate(policy, 'read', { path: 'src/main.js' }), 'return 1;');
  assert.equal(readFileSync(outside, 'utf8'), 'protected');
  assert.equal(readFileSync(join(root, 'private.txt'), 'utf8'), 'private');
});

test('symlink, directory junction and hard link cannot escape or overwrite protected content', t => {
  const { policy, root, dir } = fixture(t);
  mkdirSync(join(dir, 'protected'));
  const protectedFile = join(dir, 'protected/secret');
  writeFileSync(protectedFile, 'untouched');
  symlinkSync(join(dir, 'protected'), join(root, 'src/link'), process.platform === 'win32' ? 'junction' : 'dir');
  linkSync(protectedFile, join(root, 'src/hard'));
  for (const path of ['src/link/secret', 'src/hard']) {
    assert.throws(() => operate(policy, 'read', { path }));
    assert.throws(() => operate(policy, 'write', { path, content: 'evil' }));
  }
  assert.equal(readFileSync(protectedFile, 'utf8'), 'untouched');
});

test('extension keeps all tools blocked before policy loads and allowlists read-only tools after initialization', async t => {
  const { file, root, dir } = fixture(t, 'auditor');
  const alias = join(dir, 'replica-alias');
  symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const events = {}, tools = {};
  let active;
  restrictedTools({ registerFlag() {}, getFlag: () => file, registerTool: tool => tools[tool.name] = tool, on: (event, fn) => events[event] = fn, setActiveTools: names => active = names });
  assert.equal(events.tool_call({ toolName: 'audit_read' }).block, true);
  const previousSession = process.env.AGENT_BRIDGE_SESSION_ID;
  process.env.AGENT_BRIDGE_SESSION_ID = 'session-ack-test';
  try {
    events.session_start({}, { cwd: alias });
  } finally {
    if (previousSession === undefined) delete process.env.AGENT_BRIDGE_SESSION_ID;
    else process.env.AGENT_BRIDGE_SESSION_ID = previousSession;
  }
  const ready = JSON.parse(readFileSync(file + '.ready', 'utf8'));
  assert.equal(ready.version, 1);
  assert.equal(ready.session, 'session-ack-test');
  assert.equal(ready.role, 'auditor');
  assert.equal(ready.root, realpathSync(root));
  assert.deepEqual(active, ['audit_read', 'audit_list']);
  for (const toolName of ['bash', 'powershell', 'write', 'audit_write', 'subagent', 'mcp__anything']) assert.equal(events.tool_call({ toolName }).block, true);
  assert.equal(events.tool_call({ toolName: 'audit_read' }), undefined);
  assert.equal((await tools.audit_read.execute('id', { path: 'src/main.js' })).content[0].text, 'return 1;');
  await assert.rejects(tools.audit_write.execute('id', { path: 'src/main.js', content: 'evil' }));
});

test('failed policy initialization keeps tools blocked and does not write an acknowledgement', t => {
  const { file, root, data } = fixture(t, 'implementer');
  const events = { session_start: null, tool_call: null }, tools = {};
  restrictedTools({ registerFlag() {}, getFlag: () => file, registerTool: tool => tools[tool.name] = tool, on: (event, fn) => events[event] = fn, setActiveTools() {} });
  writeFileSync(file, JSON.stringify({ ...data, role: 'auditor' }));
  const previousSession = process.env.AGENT_BRIDGE_SESSION_ID;
  process.env.AGENT_BRIDGE_SESSION_ID = 'session-invalid';
  try {
    assert.throws(() => events.session_start({}, { cwd: root }));
  } finally {
    if (previousSession === undefined) delete process.env.AGENT_BRIDGE_SESSION_ID;
    else process.env.AGENT_BRIDGE_SESSION_ID = previousSession;
  }
  assert.throws(() => readFileSync(file + '.ready'));
  assert.equal(events.tool_call({ toolName: 'audit_read' }).block, true);
});

test('ack write failure leaves tools blocked even after active tools are set', async t => {
  const { file, root } = fixture(t, 'implementer');
  const events = { session_start: null, tool_call: null }, tools = {};
  restrictedTools({ registerFlag() {}, getFlag: () => file, registerTool: tool => tools[tool.name] = tool, on: (event, fn) => events[event] = fn, setActiveTools() {} });
  writeFileSync(file + '.ready', 'stale');
  const previousSession = process.env.AGENT_BRIDGE_SESSION_ID;
  process.env.AGENT_BRIDGE_SESSION_ID = 'session-ack-failure';
  try {
    assert.throws(() => events.session_start({}, { cwd: root }));
  } finally {
    if (previousSession === undefined) delete process.env.AGENT_BRIDGE_SESSION_ID;
    else process.env.AGENT_BRIDGE_SESSION_ID = previousSession;
  }
  assert.equal(events.tool_call({ toolName: 'audit_read' }).block, true);
  await assert.rejects(tools.audit_read.execute('id', { path: 'src/main.js' }), /Policy not initialized/);
});

test('user_bash handler blocks ! and !! shell commands with a handled failure result', t => {
  const { file, root } = fixture(t, 'auditor');
  const events = {};
  restrictedTools({ registerFlag() {}, getFlag: () => file, registerTool() {}, on: (event, fn) => events[event] = fn, setActiveTools() {} });
  assert.equal(typeof events.user_bash, 'function');
  for (const excludeFromContext of [false, true]) {
    const response = events.user_bash({ command: 'node -e "writeFileSync(marker)"', excludeFromContext, cwd: root });
    assert.equal(response.operations, undefined);
    assert.equal(response.result.exitCode, 1);
    assert.equal(response.result.cancelled, false);
    assert.equal(response.result.truncated, false);
    assert.match(response.result.output, /forbids user shell commands/);
  }
});

test('invalid policy or policy stored inside the writable replica prevents initialization', t => {
  const { root, file, data } = fixture(t);
  writeFileSync(file, JSON.stringify({ ...data, role: 'auditor' }));
  assert.throws(() => loadPolicy(file, root));
  writeFileSync(join(root, 'policy.json'), JSON.stringify(data));
  assert.throws(() => loadPolicy(join(root, 'policy.json'), root));
  writeFileSync(file, JSON.stringify({ ...data, read: ['../**'] }));
  assert.throws(() => loadPolicy(file, root));
});

test('metadata case variants are inaccessible while similarly named authorized directories still work', t => {
  const { root, policy: scoped } = fixture(t);
  const policy = { ...scoped, read: ['**'], write: ['**'] };
  for (const name of ['.git', '.GIT', '.Git', '.pi', '.PI', '.Pi']) {
    mkdirSync(join(root, name), { recursive: true });
    const path = name + '/config';
    writeFileSync(join(root, path), 'protected-metadata');
    assert.throws(() => operate(policy, 'read', { path }), /Invalid relative path/);
    assert.throws(() => operate(policy, 'write', { path, content: 'bad' }), /Invalid relative path/);
    assert.throws(() => operate(policy, 'edit', { path, oldText: 'protected', newText: 'bad' }), /Invalid relative path/);
    assert.equal(readFileSync(join(root, path), 'utf8'), 'protected-metadata');
  }
  operate(policy, 'write', { path: '.github/config', content: 'legitimate' });
  assert.equal(operate(policy, 'read', { path: '.github/config' }), 'legitimate');
});

test('edit enforces the read cap before loading or shrinking an oversized file and permits the exact limit', t => {
  const { root, policy } = fixture(t);
  const path = 'src/large.txt';
  const oversized = 'a' + 'x'.repeat(1024 * 1024);
  writeFileSync(join(root, path), oversized);
  assert.throws(() => operate(policy, 'edit', { path, oldText: 'a', newText: '' }), /File exceeds 1 MiB/);
  assert.equal(readFileSync(join(root, path), 'utf8'), oversized);
  const allowed = 'a' + 'x'.repeat(1024 * 1024 - 1);
  writeFileSync(join(root, path), allowed);
  operate(policy, 'edit', { path, oldText: 'a', newText: 'b' });
  assert.equal(operate(policy, 'read', { path }), 'b' + 'x'.repeat(1024 * 1024 - 1));
});
