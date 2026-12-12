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

console.log('\nAll launcher tests passed.\n');
