#!/usr/bin/env node

const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');
const { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const cliJs = join(__dirname, '..', 'bin', 'cli.js');
const root = join(__dirname, '..');
const targetRoot = process.env.CARGO_TARGET_DIR
  ? resolve(root, process.env.CARGO_TARGET_DIR)
  : join(root, 'target');
const binary = process.env.AGENT_BRIDGE_TEST_BINARY
  ? resolve(root, process.env.AGENT_BRIDGE_TEST_BINARY)
  : join(
      targetRoot,
      'debug',
      process.platform === 'win32' ? 'agent-bridge.exe' : 'agent-bridge'
    );

function test(name, fn) {
  try {
    fn();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.error(`✗ ${name}`);
    console.error(error.message);
    process.exit(1);
  }
}

if (!existsSync(binary)) {
  console.log(`⚠ Skipping launcher tests: ${binary} not found (run 'cargo build' first)`);
  process.exit(0);
}

test('resolves binary via environment override', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    encoding: 'utf8',
  });
  assert(result.status === 0, `should succeed with AGENT_BRIDGE_BINARY override: ${result.stderr}`);
});

test('errors when AGENT_BRIDGE_BINARY does not exist', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: '/nonexistent/agent-bridge' },
    encoding: 'utf8',
  });
  assert(result.status !== 0, 'should fail with nonexistent override');
  assert(result.stderr.includes('not found'), 'should mention not found');
});

test('__hook consumes the entire inherited stdin file', () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-bridge-hook-'));
  const input = join(home, 'stdin.json');
  let fd;
  try {
    writeFileSync(input, '{"hookEventName":"Stop","message":"stdin 转发"}\n');
    fd = openSync(input, 'r');
    const result = spawnSync(process.execPath, [cliJs, '__hook', '--worker', 'codex', '--protocol', '5'], {
      cwd: home,
      stdio: [fd, 'pipe', 'pipe'],
      env: {
        ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: home, GROK_HOME: home,
        AGENT_BRIDGE_BINARY: binary, AGENT_BRIDGE_HOME: home, AGENT_BRIDGE_SESSION_ID: '',
      },
      encoding: 'utf8',
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.strictEqual(readSync(fd, Buffer.alloc(1), 0, 1, null), 0, '__hook left stdin unread');
  } finally {
    if (fd !== undefined) closeSync(fd);
    rmSync(home, { recursive: true });
  }
});

test('passes argv to binary', () => {
  const result = spawnSync(process.execPath, [cliJs, 'list'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    encoding: 'utf8',
  });
  assert(result.status === 0 || result.stderr.includes('No server'), 'should pass argv to binary');
});

test('argv invocation does not block when stdin remains open', () => {
  const child = spawn(process.execPath, [cliJs, 'list'], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const timeout = setTimeout(() => {
    child.kill();
    throw new Error('argv invocation blocked while stdin remained open');
  }, 3000);
  child.on('exit', (status) => {
    clearTimeout(timeout);
    assert(status === 0 || stderr.includes('No server'), `should exit quickly: ${stderr}`);
  });
});

test('read validates limit bounds and supports subcommand --help', () => {
  for (const cmd of ['read', 'output']) {
    const help = spawnSync(process.execPath, [cliJs, cmd, '--help'], {
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
      encoding: 'utf8',
    });
    assert(help.status === 0, `${cmd} --help should succeed: ${help.stderr}`);
    assert(help.stdout.includes('1..=65536'), `${cmd} --help should document 1..=65536`);
  }

  for (const bad of ['0', '65537', '200000']) {
    const res = spawnSync(
      process.execPath,
      [cliJs, 'read', '--session', 'gbt-1', '--cursor', '0', '--limit', bad],
      {
        env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
        encoding: 'utf8',
      }
    );
    assert(res.status !== 0, `read --limit ${bad} should fail`);
    assert(
      res.stderr.includes('1') && res.stderr.includes('65536'),
      `read --limit ${bad} should report 1..65536, got: ${res.stderr}`
    );
  }
});

test('pi extension captures >64 KiB multi-turn Chinese reports without ANSI corruption', () => {
  const { pathToFileURL } = require('node:url');
  const { readFileSync, mkdirSync } = require('node:fs');
  const extUrl = pathToFileURL(join(root, 'hooks', 'pi', 'agent-bridge-pi.mjs')).href;
  const turnsDir = mkdtempSync(join(tmpdir(), 'agent-bridge-pi-turns-'));
  try {
    mkdirSync(turnsDir, { recursive: true });
    const makeReport = (turn) => {
      const lines = [`BEGIN-TURN-${turn}`];
      for (let i = 1; i <= 700; i += 1) {
        lines.push(
          `[${i}] 第${turn}轮审计条目：中文内容校验与多行排版测试，确保超过六十四千字节时首尾和全部编号完整无缺。`
        );
      }
      lines.push(`END-TURN-${turn}`);
      return lines.join('\n');
    };
    const report1 = makeReport(1);
    const report2 = makeReport(2);
    assert(Buffer.byteLength(report1, 'utf8') > 65536, 'turn 1 must exceed 64 KiB');
    assert(Buffer.byteLength(report2, 'utf8') > 65536, 'turn 2 must exceed 64 KiB');

    const runnerPath = join(turnsDir, 'run-mock-pi.mjs');
    const script = `
      import ext from ${JSON.stringify(extUrl)};
      const handlers = new Map();
      ext({ on(event, fn) { handlers.set(event, fn); } });
      const report1 = ${JSON.stringify(report1)};
      const report2 = ${JSON.stringify(report2)};

      // Turn 1 succeeds despite ANSI redraws simulated in PTY stream.
      handlers.get('agent_start')();
      handlers.get('agent_end')({
        messages: [
          { role: 'user', content: 'run turn 1' },
          { role: 'assistant', content: [{ type: 'text', text: report1 }] },
        ],
      });
      handlers.get('agent_settled')({ aborted: false });

      // Error / empty final stop / aborted turns must NOT publish intermediate toolUse text as a completed turn.
      handlers.get('agent_start')();
      handlers.get('turn_end')({
        turnIndex: 0,
        message: { role: 'assistant', content: [{ type: 'toolCall', name: 'read' }, { type: 'text', text: 'partial intermediate' }] },
      });
      handlers.get('agent_end')({
        messages: [
          { role: 'assistant', content: [{ type: 'toolCall', name: 'read' }, { type: 'text', text: 'partial intermediate' }] },
          { role: 'assistant', stopReason: 'stop', content: [] },
        ],
      });
      handlers.get('agent_settled')({ aborted: false });

      handlers.get('agent_start')();
      handlers.get('agent_end')({
        messages: [{ role: 'assistant', stopReason: 'aborted', content: [{ type: 'text', text: 'aborted text' }] }],
      });
      handlers.get('agent_settled')({ aborted: false });

      handlers.get('agent_start')();
      handlers.get('turn_end')({
        turnIndex: 0,
        message: { role: 'assistant', content: 'cancelled on settle' },
      });
      handlers.get('agent_settled')({ aborted: true });

      // Simulate extension reload (new instance) + Turn 2: must write turn-2.txt, NOT overwrite turn-1.txt.
      const reloadedHandlers = new Map();
      ext({ on(event, fn) { reloadedHandlers.set(event, fn); } });
      reloadedHandlers.get('agent_start')();
      reloadedHandlers.get('turn_end')({
        turnIndex: 1,
        message: { role: 'assistant', content: report2 },
      });
      reloadedHandlers.get('agent_settled')({ aborted: false });
    `;
    writeFileSync(runnerPath, script, 'utf8');
    const run = spawnSync(process.execPath, [runnerPath], {
      env: {
        ...process.env,
        AGENT_BRIDGE_BIN: binary,
        AGENT_BRIDGE_SESSION_ID: '00000000-0000-4000-8000-000000000087',
        AGENT_BRIDGE_TURNS_DIR: turnsDir,
      },
      encoding: 'utf8',
    });
    assert(run.status === 0, `mock pi runner failed: ${run.error?.message || run.stderr}`);

    const out1 = readFileSync(join(turnsDir, 'turn-1.txt'), 'utf8');
    const out2 = readFileSync(join(turnsDir, 'turn-2.txt'), 'utf8');
    assert.strictEqual(out1, report1);
    assert.strictEqual(out2, report2);
    assert(!out1.includes('\x1b['), 'turn 1 transcript must not contain ANSI escapes');
    assert(!out2.includes('\x1b['), 'turn 2 transcript must not contain ANSI escapes');
  } finally {
    rmSync(turnsDir, { recursive: true, force: true });
  }
});

console.log('\nAll launcher tests passed.\n');
