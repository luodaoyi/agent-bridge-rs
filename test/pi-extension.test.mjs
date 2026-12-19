import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { createAgentBridgePiExtension } from '../hooks/pi/agent-bridge-pi.mjs';

function createMockPi() {
  const handlers = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) {
        handlers.set(event, []);
      }
      handlers.get(event).push(handler);
    },
    emit(event, payload) {
      for (const handler of handlers.get(event) ?? []) {
        handler(payload);
      }
    },
  };
}

test('pi extension emits throttled sanitized progress events and filters empty updates', () => {
  const pi = createMockPi();
  const sent = [];
  let now = 10_000;

  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    cwd: () => '/tmp/repo',
    nowMs: () => now,
    emitPayload: (payload) => sent.push(payload),
  });

  pi.emit('turn_start', { turnIndex: 0, timestamp: now });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].hook_event_name, 'Progress');
  assert.equal(sent[0].progress_kind, 'turn_started');

  // Empty delta and unknown event types are ignored.
  pi.emit('message_update', { assistantMessageEvent: { type: 'text_delta', delta: '' } });
  pi.emit('message_update', { assistantMessageEvent: { type: 'start' } });
  assert.equal(sent.length, 1);

  // First toolcall_delta passes immediately because progress_kind changed, and omits secret args.
  pi.emit('message_update', {
    assistantMessageEvent: { type: 'toolcall_delta', delta: '{"secret":"token-123"}' },
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].progress_kind, 'tool_args_delta');
  assert.equal(JSON.stringify(sent[1]).includes('token-123'), false);

  // Subsequent toolcall_delta within 1000ms is throttled.
  now += 400;
  pi.emit('message_update', {
    assistantMessageEvent: { type: 'toolcall_delta', delta: '{"more":true}' },
  });
  assert.equal(sent.length, 2);

  // After 1000ms window passes, same progress_kind emits again.
  now += 700;
  pi.emit('message_update', {
    assistantMessageEvent: { type: 'toolcall_delta', delta: '{"more":true}' },
  });
  assert.equal(sent.length, 3);

  // Switching to text_delta emits immediately without waiting for throttle window.
  now += 50;
  pi.emit('message_update', {
    assistantMessageEvent: { type: 'text_delta', delta: 'hello world' },
  });
  assert.equal(sent.length, 4);
  assert.equal(sent[3].progress_kind, 'text_delta');
  assert.equal(JSON.stringify(sent[3]).includes('hello world'), false);
});

test('pi extension deduplicates identical tool_execution_update, emits equal-length changes, and emits lifecycle immediately', () => {
  const pi = createMockPi();
  const sent = [];
  let now = 50_000;

  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    cwd: () => '/tmp/repo',
    nowMs: () => now,
    emitPayload: (payload) => sent.push(payload),
  });

  pi.emit('tool_execution_start', { toolCallId: 'call-1', toolName: 'bash', args: { cmd: 'ls' } });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].hook_event_name, 'PreToolUse');
  assert.equal(sent[0].tool_name, 'bash');

  // Empty partialResult is ignored.
  pi.emit('tool_execution_update', { toolCallId: 'call-1', toolName: 'bash', partialResult: '' });
  assert.equal(sent.length, 1);

  // Meaningful partialResult emits tool_output; identical repeat is ignored.
  pi.emit('tool_execution_update', {
    toolCallId: 'call-1',
    toolName: 'bash',
    partialResult: 'step 1\n',
  });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].progress_kind, 'tool_output');
  assert.equal(sent[1].tool_name, 'bash');
  assert.equal(JSON.stringify(sent[1]).includes('step 1'), false);

  now += 2000;
  pi.emit('tool_execution_update', {
    toolCallId: 'call-1',
    toolName: 'bash',
    partialResult: 'step 1\n',
  });
  assert.equal(sent.length, 2);

  // Equal-length but different content emits after throttle window without leaking content.
  pi.emit('tool_execution_update', {
    toolCallId: 'call-1',
    toolName: 'bash',
    partialResult: 'step 2\n',
  });
  assert.equal(sent.length, 3);
  assert.equal(JSON.stringify(sent[2]).includes('step 2'), false);

  pi.emit('tool_execution_end', { toolCallId: 'call-1', toolName: 'bash', isError: false });
  pi.emit('agent_settled', { aborted: false });
  assert.equal(sent[3].hook_event_name, 'PostToolUse');
  assert.equal(sent[4].hook_event_name, 'Stop');
});

test('pi extension preserves parallel tool deduplication across other tool starts and ends', () => {
  const pi = createMockPi();
  const sent = [];
  let now = 80_000;

  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    cwd: () => '/tmp/repo',
    nowMs: () => now,
    emitPayload: (payload) => sent.push(payload),
  });

  pi.emit('tool_execution_start', { toolCallId: 'call-a', toolName: 'bash' });
  pi.emit('tool_execution_update', {
    toolCallId: 'call-a',
    toolName: 'bash',
    partialResult: 'same output',
  });
  assert.equal(sent.length, 2);

  // Starting and ending a second parallel tool must NOT clear call-a's deduplication signature.
  now += 2000;
  pi.emit('tool_execution_start', { toolCallId: 'call-b', toolName: 'read' });
  pi.emit('tool_execution_end', { toolCallId: 'call-b', toolName: 'read', isError: false });
  now += 2000;
  pi.emit('tool_execution_update', {
    toolCallId: 'call-a',
    toolName: 'bash',
    partialResult: 'same output',
  });
  assert.equal(sent.length, 4);
});

test('pi extension ignores duplicate turn_start, late/empty tool_execution_update, and redacts ui_prompt title', () => {
  const pi = createMockPi();
  const sent = [];
  let now = 90_000;

  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    cwd: () => '/tmp/repo',
    nowMs: () => now,
    emitPayload: (payload) => sent.push(payload),
  });

  pi.emit('turn_start', { turnIndex: 1, timestamp: now });
  pi.emit('turn_start', { turnIndex: 1, timestamp: now + 10 });
  assert.equal(sent.length, 1);

  pi.emit('tool_execution_start', { toolCallId: 'call-z', toolName: 'bash' });
  // Empty structured outputs are ignored.
  pi.emit('tool_execution_update', {
    toolCallId: 'call-z',
    toolName: 'bash',
    partialResult: { content: [] },
  });
  pi.emit('tool_execution_update', {
    toolCallId: 'call-z',
    toolName: 'bash',
    partialResult: { text: '' },
  });
  assert.equal(sent.length, 2);

  pi.emit('tool_execution_end', { toolCallId: 'call-z', toolName: 'bash', isError: false });
  assert.equal(sent.length, 3);

  // Late tool_execution_update after tool_execution_end is ignored.
  now += 2000;
  pi.emit('tool_execution_update', {
    toolCallId: 'call-z',
    toolName: 'bash',
    partialResult: 'late chunk',
  });
  assert.equal(sent.length, 3);

  // ui_prompt_start must NOT leak sensitive title/message text.
  pi.emit('ui_prompt_start', {
    kind: 'confirm',
    title: 'Approve secret-key-999?',
    message: 'token=xyz',
  });
  assert.equal(sent.length, 4);
  assert.equal(sent[3].hook_event_name, 'PermissionRequest');
  assert.equal(sent[3].message, 'ui_prompt:confirm');
  assert.equal(JSON.stringify(sent[3]).includes('secret-key-999'), false);
  assert.equal(JSON.stringify(sent[3]).includes('token=xyz'), false);
});

test('Pi sends structured failure and interrupt rather than successful Stop', () => {
  const pi = createMockPi();
  const sent = [];
  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    cwd: () => '/tmp/repo',
    emitPayload: (payload) => sent.push(payload),
  });

  pi.emit('agent_start', {});
  pi.emit('agent_end', {
    messages: [{ role: 'assistant', content: 'private provider message', stopReason: 'error' }],
  });
  pi.emit('agent_settled', { aborted: false });
  assert.equal(sent.at(-1).hook_event_name, 'StopFailure');
  assert.equal(JSON.stringify(sent).includes('private provider message'), false);

  pi.emit('agent_start', {});
  pi.emit('agent_settled', { aborted: true });
  assert.equal(sent.at(-1).hook_event_name, 'Interrupt');

  pi.emit('agent_start', {});
  pi.emit('agent_end', { messages: [{ role: 'assistant', stopReason: 'stop' }] });
  pi.emit('agent_settled', { aborted: false });
  assert.equal(sent.at(-1).hook_event_name, 'Stop');
});

test('Pi attaches a result turn only after persisting that turn, never for an older report', () => {
  const turnsDir = mkdtempSync(join(tmpdir(), 'bridge-pi-result-receipt-'));
  const pi = createMockPi();
  const sent = [];
  createAgentBridgePiExtension(pi, {
    bridgeBin: 'agent-bridge',
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    turnsDir,
    cwd: () => turnsDir,
    emitPayload: (payload) => sent.push(payload),
  });
  const finish = (content) => {
    pi.emit('agent_start', {});
    pi.emit('agent_end', { messages: [{ role: 'assistant', content, stopReason: 'stop' }] });
    pi.emit('agent_settled', { aborted: false });
    assert.equal(sent.at(-1).hook_event_name, 'Stop');
    return sent.at(-1).result_turn;
  };

  try {
    assert.equal(finish('当前报告'), 1);
    assert.equal(readFileSync(join(turnsDir, 'turn-1.txt'), 'utf8'), '当前报告');
    assert.equal(finish(''), undefined);
    assert.deepEqual(readdirSync(turnsDir), ['turn-1.txt']);

    const blockedWrite = join(turnsDir, `.turn-2.${process.pid}.tmp`);
    mkdirSync(blockedWrite);
    assert.equal(finish('不能写入'), undefined);
    assert.equal(readdirSync(turnsDir).includes('turn-2.txt'), false);
    rmSync(blockedWrite, { recursive: true });
    assert.equal(finish('下一份报告'), 2);
    assert.equal(readFileSync(join(turnsDir, 'turn-2.txt'), 'utf8'), '下一份报告');
  } finally {
    rmSync(turnsDir, { recursive: true, force: true });
  }
});

test('Pi tool and result hooks await a delayed real start helper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-pi-hook-order-'));
  const script = join(dir, 'hook-helper.cjs');
  const started = join(dir, 'first-hook-started');
  const release = join(dir, 'release-first-hook');
  const delivered = join(dir, 'delivered.ndjson');
  const children = [];
  let finished = 0;
  writeFileSync(script, String.raw`
const { appendFileSync, existsSync, writeFileSync } = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
(async () => {
  const [started, release, delivered] = process.argv.slice(2);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const payload = JSON.parse(Buffer.concat(chunks));
  if (payload.hook_event_name === 'UserPromptSubmit') {
    writeFileSync(started, 'ready');
    const deadline = Date.now() + 5000;
    while (!existsSync(release)) {
      if (Date.now() >= deadline) throw new Error('fixture was not released');
      await sleep(10);
    }
  }
  appendFileSync(delivered, JSON.stringify(payload) + '\n');
})().catch((error) => { process.stderr.write(String(error)); process.exitCode = 1; });
`);
  const until = async (predicate) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() >= deadline) assert.fail('fixture helper did not reach expected state');
      await sleep(10);
    }
  };
  const pi = createMockPi();
  createAgentBridgePiExtension(pi, {
    bridgeBin: process.execPath,
    sessionId: '01234567-89ab-4def-8123-456789abcdef',
    turnsDir: dir,
    cwd: () => dir,
    spawnHelper: (program, _args, options) => {
      const child = spawn(program, [script, started, release, delivered], options);
      children.push(new Promise((resolve) => child.once('close', (code) => {
        finished += 1;
        resolve(code);
      })));
      return child;
    },
  });
  try {
    pi.emit('input', {});
    await Promise.resolve();
    assert.equal(children.length, 0, 'UI input alone must not submit a turn');
    pi.emit('agent_start', {});
    pi.emit('tool_execution_start', { toolName: 'read', toolCallId: 'fixture-tool' });
    pi.emit('tool_execution_end', { toolName: 'read', toolCallId: 'fixture-tool' });
    pi.emit('agent_end', { messages: [{ role: 'assistant', content: '本轮报告', stopReason: 'stop' }] });
    pi.emit('agent_settled', { aborted: false });
    await until(() => existsSync(started));
    assert.equal(children.length, 1, 'tool or Stop helpers must not overtake the earlier submit');
    assert.equal(existsSync(delivered), false);
    assert.equal(readFileSync(join(dir, 'turn-1.txt'), 'utf8'), '本轮报告');

    writeFileSync(release, 'go');
    await until(() => finished === 4);
    assert.deepEqual(await Promise.all(children), [0, 0, 0, 0]);
    pi.emit('agent_start', {});
    pi.emit('agent_end', { messages: [{ role: 'assistant', content: '启动提示', stopReason: 'stop' }] });
    pi.emit('agent_settled', { aborted: false });
    await until(() => finished === 6);
    assert.deepEqual(await Promise.all(children), [0, 0, 0, 0, 0, 0]);
    const events = readFileSync(delivered, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(events.map((event) => event.hook_event_name), [
      'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'UserPromptSubmit', 'Stop',
    ]);
    assert.equal(events[1].tool_call_id, 'fixture-tool');
    assert.equal(events[2].tool_call_id, 'fixture-tool');
    assert.equal(events[3].result_turn, 1);
    assert.equal(events[5].result_turn, 2);
  } finally {
    writeFileSync(release, 'go');
    await Promise.all(children);
    rmSync(dir, { recursive: true, force: true });
  }
});
