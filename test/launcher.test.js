#!/usr/bin/env node

const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');
const { closeSync, chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } = require('node:fs');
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

async function test(name, fn) {
  try {
    await fn();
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

async function runAll() {
  await test('resolves binary via environment override', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    encoding: 'utf8',
  });
  assert(result.status === 0, `should succeed with AGENT_BRIDGE_BINARY override: ${result.stderr}`);
});

  await test('errors when AGENT_BRIDGE_BINARY does not exist', () => {
  const result = spawnSync(process.execPath, [cliJs, '--version'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: '/nonexistent/agent-bridge' },
    encoding: 'utf8',
  });
  assert(result.status !== 0, 'should fail with nonexistent override');
  assert(result.stderr.includes('not found'), 'should mention not found');
});

  await test('__hook consumes the entire inherited stdin file', () => {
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

  await test('passes argv to binary', () => {
  const result = spawnSync(process.execPath, [cliJs, 'list'], {
    env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    encoding: 'utf8',
  });
  assert(result.status === 0 || result.stderr.includes('No server'), 'should pass argv to binary');
});

  await test('argv invocation does not block when stdin remains open', () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cliJs, 'list'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('argv invocation blocked while stdin remained open'));
    }, 3000);
    child.on('exit', (status) => {
      clearTimeout(timeout);
      try {
        assert(status === 0 || stderr.includes('No server'), `should exit quickly: ${stderr}`);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  }));

  await test('read validates limit bounds and supports subcommand --help', () => {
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

  await test('pi extension captures >64 KiB multi-turn Chinese reports without ANSI corruption', () => {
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

  await test('pi-extension unit suite passes', () => {
  const result = spawnSync(
    process.execPath,
    ['--test', join(__dirname, 'pi-extension.test.mjs'), join(__dirname, 'pi-policy.test.mjs')],
    { encoding: 'utf8' }
  );
  assert.strictEqual(
    result.status,
    0,
    `pi-extension.test.mjs failed:\n${result.stdout}\n${result.stderr}`
  );
});

  await test('binary e2e: Pi extension + PTY Preparing tools redraw triggers stalled and tool_silent accurately', () => {
  const tmpBase = process.platform === 'win32' ? tmpdir() : '/tmp';
  const workDir = mkdtempSync(join(tmpBase, 'ab88-'));
  const homeDir = join(workDir, 'home');
  const repoDir = join(workDir, 'repo');
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });
  if (process.platform !== 'win32') {
    chmodSync(workDir, 0o700);
    chmodSync(homeDir, 0o700);
  }

  const mockPiJs = join(workDir, 'mock-pi.mjs');
  writeFileSync(
    mockPiJs,
    `
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const eIdx = args.indexOf('-e');
if (eIdx === -1 || !args[eIdx + 1]) {
  console.error('missing -e extension arg');
  process.exit(2);
}
const extMod = await import(pathToFileURL(args[eIdx + 1]).href);
const handlers = new Map();
extMod.default({
  on(event, fn) {
    if (!handlers.has(event)) handlers.set(event, []);
    handlers.get(event).push(fn);
  },
});
const emitExt = (event, payload) => {
  for (const fn of handlers.get(event) ?? []) {
    fn(payload);
  }
};

emitExt('session_start', {});
emitExt('input', {});
emitExt('agent_start', {});
emitExt('turn_start', { turnIndex: 0 });
process.stdout.write('Preparing tools...\\n');

let frame = 0;
const frames = ['⠋', '⠙', '⠹', '⠸'];
const timer = setInterval(() => {
  process.stdout.write('\\x1b[2K\\r' + frames[frame++ % frames.length] + ' Preparing tools...');
}, 40);

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  if (buf.includes('TOOL_SILENT')) {
    buf = buf.replace('TOOL_SILENT', '');
    emitExt('tool_execution_start', { toolCallId: 'call-e2e-1', toolName: 'bash' });
  }
  if (buf.includes('FINISH')) {
    buf = buf.replace('FINISH', '');
    clearInterval(timer);
    emitExt('tool_execution_end', { toolCallId: 'call-e2e-1', toolName: 'bash', isError: false });
    emitExt('agent_end', {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'E2E-FINAL-OK' }] }],
    });
    emitExt('agent_settled', { aborted: false });
  }
});

setTimeout(() => {
  clearInterval(timer);
  process.exit(0);
}, 30000);
`,
    'utf8'
  );

  let mockPiBin;
  if (process.platform === 'win32') {
    mockPiBin = join(workDir, 'mock-pi.cmd');
    writeFileSync(
      mockPiBin,
      `@echo off\r\n"${process.execPath}" "%~dp0mock-pi.mjs" %*\r\n`,
      'utf8'
    );
  } else {
    mockPiBin = join(workDir, 'mock-pi.sh');
    writeFileSync(
      mockPiBin,
      `#!/usr/bin/env sh\nexec "${process.execPath}" "${mockPiJs}" "$@"\n`,
      'utf8'
    );
    chmodSync(mockPiBin, 0o755);
  }

  const unique = `${process.pid}-${Date.now()}`;
  const isoEnv = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    LOCALAPPDATA: homeDir,
    AGENT_BRIDGE_HOME: join(workDir, 'ab-home'),
    AGENTS_DIR: join(workDir, 'agents'),
    AGY_CONFIG_DIR: join(workDir, 'agy'),
    XDG_RUNTIME_DIR: workDir,
    USERNAME: `ab88-${unique}`,
    USERDOMAIN: 'local',
    AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
    PI_BIN: mockPiBin,
  };

  const runBridge = (bridgeArgs, allowFail = false) => {
    const res = spawnSync(binary, bridgeArgs, {
      cwd: repoDir,
      env: isoEnv,
      encoding: 'utf8',
    });
    if (!allowFail && res.status !== 0) {
      throw new Error(
        `agent-bridge ${bridgeArgs.join(' ')} failed (${res.status}):\nstdout: ${res.stdout}\nstderr: ${res.stderr}`
      );
    }
    return JSON.parse(res.stdout);
  };

  try {
    const created = runBridge(['create', '--worker', 'pi', '--cwd', repoDir]);
    assert.strictEqual(created.ok, true);
    const sessionId = created.result.value.session;

    // 1. Pure PTY Preparing tools spinner redraws must trigger wait_reason=stalled.
    const stalled = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '1200',
    ]);
    assert.strictEqual(stalled.ok, true, `stalled not ok: ${JSON.stringify(stalled)}`);
    const stalledVal = stalled.result.value;
    assert.strictEqual(stalledVal.timed_out, true, `stalled expected timed_out=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.stalled, true, `stalled expected stalled=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.wait_reason, 'stalled', `stalled expected wait_reason=stalled: ${JSON.stringify(stalledVal)}`);

    // 2. Trigger tool_execution_start(bash) while PTY keeps redrawing -> must report tool_silent without killing session.
    runBridge(['send', '--session', sessionId, '--text', 'TOOL_SILENT']);
    const toolSilent = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '1200',
    ]);
    assert.strictEqual(toolSilent.ok, true, `toolSilent not ok: ${JSON.stringify(toolSilent)}`);
    const toolVal = toolSilent.result.value;
    assert.strictEqual(toolVal.timed_out, true, `toolSilent expected timed_out=true: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.stalled, true, `toolSilent expected stalled=true: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.wait_reason, 'tool_silent', `toolSilent expected wait_reason=tool_silent: ${JSON.stringify(toolVal)}`);
    assert.strictEqual(toolVal.tool_name, 'bash', `toolSilent expected tool_name=bash: ${JSON.stringify(toolVal)}`);

    // 3. Finish turn -> wait returns completed and raw read + structured output remain intact.
    runBridge(['send', '--session', sessionId, '--text', 'FINISH']);
    const completed = runBridge([
      'wait',
      '--session',
      sessionId,
      '--for',
      'tui-idle',
      '--stall-timeout-ms',
      '5000',
    ]);
    assert.strictEqual(completed.ok, true, `completed not ok: ${JSON.stringify(completed)}`);
    assert.strictEqual(
      completed.result.value.satisfied,
      true,
      `completed expected satisfied=true: ${JSON.stringify(completed.result.value)}`
    );
    assert.strictEqual(
      completed.result.value.wait_reason,
      'completed',
      `completed expected wait_reason=completed: ${JSON.stringify(completed.result.value)}`
    );

    const rawRead = runBridge(['read', '--session', sessionId, '--cursor', '0', '--limit', '65536']);
    assert(rawRead.result.value.next_cursor > 0, 'expected non-empty raw PTY bytes');
    assert(
      (rawRead.result.value.screen || '').includes('Preparing tools...'),
      `expected rendered screen to contain Preparing tools..., got: ${rawRead.result.value.screen}`
    );

    const turnOutput = runBridge(['output', '--session', sessionId, '--turn', 'latest']);
    assert.strictEqual(turnOutput.result.value.text, 'E2E-FINAL-OK');

    runBridge(['close', '--session', sessionId]);

    // Exercise the actual CLI/IPC create receipt with the same local test worker.
    const policy = join(workDir, 'receipt-policy.json');
    writeFileSync(policy, JSON.stringify({
      version: 1, role: 'auditor', root: repoDir, read: ['src/**'], write: [],
    }));
    const instance = runBridge(['server', 'status']).result.value.instance_id;
    assert(instance, 'Runtime should report its instance');
    const create = ['create', '--worker', 'pi', '--cwd', repoDir, '--model', 'synthetic-model',
      '--owner', 'bridge:receipt-test', '--pi-policy', policy, '--pi-create-instance'];
    assert.strictEqual(runBridge([...create, instance + '-previous'], true).ok, false);
    assert.strictEqual(runBridge(['list']).result.value.sessions.length, 0);
    const restricted = runBridge([...create, instance]).result.value.session;
    assert.strictEqual(runBridge([...create, instance]).result.value.session, restricted);
    assert.strictEqual(runBridge(['list']).result.value.sessions.length, 1);
    const different = create.map(value => value === 'synthetic-model' ? 'different-model' : value);
    assert.strictEqual(runBridge([...different, instance], true).ok, false);
    runBridge(['close', '--session', restricted]);
    assert.strictEqual(runBridge([...create, instance], true).ok, false);
    assert.strictEqual(runBridge(['list']).result.value.sessions.length, 0);
  } finally {
    spawnSync(binary, ['server', 'stop'], {
      cwd: repoDir,
      env: isoEnv,
      encoding: 'utf8',
    });
    assert(resolve(workDir).startsWith(join(resolve(tmpBase), 'ab88-')), 'cleanup must stay in the owned test directory');
    // Runtime stop is acknowledged before its process releases Windows cwd handles.
    rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

  await test('live policy probe requires explicit opt-in and configured roles before Runtime launch', () => {
    const workDir = mkdtempSync(join(tmpdir(), 'policy-probe-optin-'));
    try {
      const config = join(workDir, 'models.json');
      const output = join(workDir, 'evidence');
      writeFileSync(config, '{}');
      const args = [join(root, 'scripts', 'pi-policy-probe.mjs'), '--binary', join(workDir, 'missing-binary'), '--config', config, '--output', output];
      const missingOptIn = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
      assert.notStrictEqual(missingOptIn.status, 0);
      assert.match(missingOptIn.stderr, /Explicit opt-in required/);
      assert.strictEqual(existsSync(output), false);
      const missingRoles = spawnSync(process.execPath, [...args, '--run-live'], { encoding: 'utf8', windowsHide: true });
      assert.notStrictEqual(missingRoles.status, 0);
      assert.match(missingRoles.stderr, /Explicit role models required/);
      assert.strictEqual(existsSync(join(output, 'runtime')), false);
      assert.strictEqual(existsSync(join(output, 'pi-sessions')), false);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  });

  console.log('\nAll launcher tests passed.\n');
}

runAll().catch((error) => {
  console.error(error);
  process.exit(1);
});
