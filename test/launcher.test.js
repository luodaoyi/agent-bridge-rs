#!/usr/bin/env node

const assert = require('node:assert');
const { spawnSync, spawn } = require('node:child_process');
const { closeSync, chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: pollDelay } = require('node:timers/promises');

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

async function poll(fn, message, sleep = pollDelay) {
  for (let waits = 0; waits <= 60; waits++) {
    const value = fn();
    if (value) return value;
    if (waits < 60) await sleep(50);
  }
  assert.fail(typeof message === 'function' ? message() : message);
}

async function runAll() {
  await test('launcher polls after the sixtieth wait without creating a new wait or promoting diagnostics', async () => {
    for (const readyAfter of [59, 60, 61]) {
      const row = { worker: 'grok', pid: 123 };
      const observations = [];
      let waits = 0;
      let diagnostics = 0;
      const result = poll(() => {
        observations.push(waits);
        return waits >= readyAfter ? row : undefined;
      }, () => {
        diagnostics++;
        return 'fixture still missing at the deadline';
      }, async ms => {
        assert.strictEqual(ms, 50);
        waits++;
      });
      if (readyAfter <= 60) {
        assert.strictEqual(await result, row);
      } else {
        await assert.rejects(result, /fixture still missing at the deadline/);
      }
      assert.strictEqual(waits, Math.min(readyAfter, 60));
      assert.deepStrictEqual(observations, Array.from({ length: waits + 1 }, (_, i) => i));
      assert.strictEqual(diagnostics, readyAfter > 60 ? 1 : 0);
    }
  });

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

  // Help dispatch is stateless; a bare "list" may start a detached normal Runtime.
  const argvSmoke = [cliJs, 'read', '--help'];
  await test('passes argv to binary', () => {
    const result = spawnSync(process.execPath, argvSmoke, {
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
      encoding: 'utf8',
    });
    assert.strictEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /--cursor/, 'should forward the read subcommand');
  });

  await test('argv invocation does not block when stdin remains open', () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argvSmoke, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, AGENT_BRIDGE_BINARY: binary },
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error('argv invocation blocked while stdin remained open'));
    }, 3000);
    child.on('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.on('close', (status) => {
      clearTimeout(timeout);
      try {
        assert.strictEqual(status, 0, `should exit quickly: ${stderr}`);
        assert.match(stdout, /--cursor/, 'should forward read help with stdin open');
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


  await test('binary e2e: existing host and Worker matrix starts only synthetic subprocesses', async () => {
    const { realpathSync: { native: realPath } } = require('node:fs');
    const { delimiter } = require('node:path');
    const { once } = require('node:events');
    const { setTimeout: delay } = require('node:timers/promises');
    const home = mkdtempSync(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'ab-matrix-'));
    const cwd = join(home, 'worker cwd');
    mkdirSync(cwd);
    // The Windows runner may spell the same directory using a DOS 8.3 alias.
    const expectedCwd = realPath(cwd);
    const trace = join(home, 'worker-trace.jsonl');
    const grokEffort = join(home, 'fixture-grok-effort');
    const permissionPrompt = 'fixture structured permission';
    const permissionTrace = join(home, 'permission-events');
    const permissionStage = join(home, 'permission-stage');
    const versionOverride = join(home, 'fixture-version');
    const agyHelpVariant = join(home, 'agy-help-variant');
    const qoderInputTrace = join(home, 'qoder-input.jsonl');
    const qoderRelease = join(home, 'qoder-release');
    const hostKeys = [
      'ANTIGRAVITY_CONVERSATION_ID', 'ANTIGRAVITY_TRAJECTORY_ID', 'ANTIGRAVITY_AGENT',
      'CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'AGENT_BRIDGE_CLIENT_KIND', 'AGENT_BRIDGE_CLIENT_SESSION_ID',
    ];
    const isoEnv = {
      ...process.env,
      HOME: home, USERPROFILE: home, LOCALAPPDATA: home, CODEX_HOME: join(home, 'codex-state'),
      GROK_HOME: join(home, 'grok-state'), AGENT_BRIDGE_HOME: join(home, 'bridge'),
      XDG_RUNTIME_DIR: home, USERNAME: 'ab-matrix-' + process.pid, USERDOMAIN: 'local',
      AGENT_BRIDGE_WEB_ADDR: '127.0.0.1:0',
      PATH: home + delimiter + process.env.PATH,
    };
    for (const name of [...hostKeys, 'AGENT_BRIDGE_SESSION_ID', 'AGENT_BRIDGE_WORKER']) delete isoEnv[name];
    mkdirSync(join(home, 'node_modules'));
    const makeStub = (worker) => {
      const script = join('node_modules', worker + '-stub.cjs');
      writeFileSync(join(home, script), [
        "const { appendFileSync } = require('node:fs');",
        'const argv = process.argv.slice(2);',
        'appendFileSync(' + JSON.stringify(trace) + ', JSON.stringify({ worker: ' + JSON.stringify(worker) +
          ', argv, cwd: process.cwd(), pid: process.pid, marker: process.env.AGENT_BRIDGE_WORKER ?? null,' +
          ' session: process.env.AGENT_BRIDGE_SESSION_ID ?? null, inheritedHost: ' + JSON.stringify(hostKeys) +
          '.some(key => Object.hasOwn(process.env, key)) }) + "\\n");',
        'if (argv.includes("--version")) { const file = ' + JSON.stringify(versionOverride) +
          '; console.log(require("node:fs").existsSync(file) ? require("node:fs").readFileSync(file, "utf8") : ' +
          JSON.stringify(['qoder', 'qoder-ide'].includes(worker) ? '1.2.1' : '1.10.0') + '); process.exit(0); }',
        "if (argv.includes('--help')) {",
        '  console.log("  --model <MODEL>");',
        '  if (' + JSON.stringify(worker) + ' === "qoder") {',
        '    console.log("Qoder CLI");',
        '    console.log("  --session-id <id>              Start a new named session");',
        '    console.log("  --input-format <format>       Input format: text, stream-json");',
        '    console.log("  --output-format <format>      Output format: text, json, stream-json");',
        '    console.log("  --print                       One task, non-interactive");',
        '    console.log("  --permission-mode <mode>      Permission mode: default, dont_ask, auto");',
        '    console.log("  --strict-mcp-config            Do not discover MCP servers");',
        '    console.log("  --setting-sources <source>     Settings source filter");',
        '    console.log("  --no-session-persistence       Disable session persistence");',
        '  }',
        '  if (' + JSON.stringify(worker) + ' === "codex") console.log("  -c, --config <key=value>");',
        '  if (' + JSON.stringify(worker) + ' === "pi") console.log("  --thinking <level>  Thinking level (off, minimal, low, medium, high, xhigh)");',
        '  if (' + JSON.stringify(worker) + ' === "agy") {',
        '    const fs = require("node:fs"), variantPath = ' + JSON.stringify(agyHelpVariant) + ';',
        '    const variant = fs.existsSync(variantPath) ? fs.readFileSync(variantPath, "utf8") : "";',
        '    console.error("  --input-format                  Input format: it requires --output-format stream-json (default text)");',
        '    const formats = variant === "no-json" ? "text, stream-json" : "text, json, stream-json";',
        '    console.error("  --output-format                 Output format for print mode (" + formats + ") (default text)");',
        '    for (const option of ["-p, --print <prompt>", "--disable-slash-commands", "--no-server", "--effort <level> (none|low|medium|high|xhigh|max)"]) console.error("  " + option);',
        '    if (variant !== "no-settings") console.error("  --settings <json>");',
        '  }',
        '  if (' + JSON.stringify('grok') + ' === ' + JSON.stringify(worker) +
          ' && require("node:fs").existsSync(' + JSON.stringify(grokEffort) + ')) console.log("  --effort <level>  Reasoning effort");',
        '  process.exit(0);',
        '}',
        'if (argv.includes(' + JSON.stringify(permissionPrompt) + ')) {',
        '  const session_id = argv[argv.indexOf("--session-id") + 1];',
        '  const fire = (kind, tool) => {',
        '    const result = require("node:child_process").spawnSync(' + JSON.stringify(binary) +
          ', ["__hook", "--worker", "grok"], { windowsHide: true, input: JSON.stringify({' +
          ' hook_event_name: kind, session_id, cwd: process.cwd(), tool_name: "fixture-helper", tool_call_id: tool }) });',
        '    if (result.status !== 0) process.exit(3);',
        '    appendFileSync(' + JSON.stringify(permissionTrace) + ', kind + ":" + tool + "\\n");',
        '  };',
        '  fire("PermissionRequest", "permission-1");',
        '  let lastStage = "";',
        '  const fs = require("node:fs"), stagePath = ' + JSON.stringify(permissionStage) + ';',
        '  const stages = setInterval(() => {',
        '    const stage = fs.existsSync(stagePath) ? fs.readFileSync(stagePath, "utf8") : "";',
        '    if (stage === lastStage) return;',
        '    lastStage = stage;',
        '    if (stage === "unrelated") fire("PostToolUse", "other-2");',
        '    if (stage === "resolved") fire("PostToolUse", "permission-1");',
        '    if (stage === "stopped") { fire("Stop", "permission-1"); clearInterval(stages); }',
        '  }, 25);',
        '}',
        'if (' + JSON.stringify(worker) + ' === "agy") {',
        '  const prompt = argv[argv.indexOf("--print") + 1];',
        '  if (prompt === "hold AGY fixture") { setTimeout(() => {}, 20000); } else {',
        '    const input = require("node:fs").readFileSync("agy-sample.txt", "utf8");',
        '    console.error(JSON.stringify({ conversation_id: "diagnostic", status: "SUCCESS", response: "stderr only" }));',
        '    console.log(JSON.stringify({ conversation_id: "fixture-cid", status: prompt === "fail AGY fixture" ? "ERROR" : "SUCCESS", response: input }));',
        '  }',
        '} else if (' + JSON.stringify(worker) + ' === "qoder") {',
        '  const fs = require("node:fs");',
        '  let prompt = "";',
        '  process.stdin.setEncoding("utf8");',
        '  process.stdin.on("data", chunk => { prompt += chunk; });',
        '  process.stdin.on("end", () => {',
        '    appendFileSync(' + JSON.stringify(qoderInputTrace) + ', JSON.stringify({ pid: process.pid, prompt }) + "\\n");',
        '    const session_id = argv[argv.indexOf("--session-id") + 1];',
        '    let eventNumber = 0;',
        '    const emit = value => console.log(JSON.stringify({ uuid: "fixture-" + process.pid + "-" + (++eventNumber), session_id, ...value }));',
        '    emit({ type: "system", subtype: "init", permissionMode: prompt === "Qoder wrong approval mode" ? "bypassPermissions" : "dontAsk", qodercli_version: prompt === "Qoder runtime version changed" ? "1.2.0" : "1.2.1" });',
        '    if (prompt === "Qoder fixture held before completion") {',
        '      console.error("Authorization pending");',
        '      setTimeout(() => {}, 20000);',
        '      return;',
        '    }',
        '    const complete = () => {',
        '      const result = fs.readFileSync("qoder-sample.txt", "utf8");',
        '      emit({ type: "assistant", session_id: prompt === "Qoder foreign event" ? "foreign" : session_id, message: { role: "assistant", content: [{type: "text", text: "interim reply"}] } });',
        '      console.error(JSON.stringify({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", session_id, result: "stderr decoy" }));',
        '      const terminal = { type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", permission_denials: [], result };',
        '      if (prompt === "Qoder permission refused") terminal.permission_denials.push({tool_name: "read_file", tool_use_id: "fixture-read"});',
        '      if (prompt === "Qoder wrong session") terminal.session_id = "foreign";',
        '      if (prompt === "Qoder tool ended turn") terminal.terminal_reason = "hook_stopped";',
        '      if (prompt === "Qoder truncated") terminal.stop_reason = "max_tokens";',
        '      if (prompt === "Qoder refused") terminal.stop_reason = "refusal";',
        '      if (prompt === "Qoder API failure") Object.assign(terminal, { subtype: "error", is_error: true, terminal_reason: "api_error" });',
        '      if (prompt !== "Qoder incomplete") emit(terminal);',
        '      if (prompt === "Qoder failed exit") process.exitCode = 9;',
        '    };',
        '    if (prompt.startsWith("Qoder concurrency ")) {',
        '      const timer = setInterval(() => {',
        '        if (!fs.existsSync(' + JSON.stringify(qoderRelease) + ')) return;',
        '        clearInterval(timer);',
        '        complete();',
        '      }, 25);',
        '    } else complete();',
        '  });',
        '  process.stdin.resume();',
        '} else { setTimeout(() => {}, 20000); }',
      ].join('\n'));
      const win = process.platform === 'win32';
      const stub = join(home, worker + (win ? '.cmd' : ''));
      writeFileSync(stub, win
        ? '@echo off\r\n"' + process.execPath + '" "%~dp0' + script + '" %*\r\n'
        : '#!/usr/bin/env sh\nexec "' + process.execPath + '" "' + join(home, script) + '" "$@"\n',
      { mode: 0o700 });
      return stub;
    };
    for (const worker of ['codex', 'grok', 'pi', 'agy', 'qoder']) isoEnv[worker.toUpperCase() + '_BIN'] = makeStub(worker);
    const qoderIde = makeStub('qoder-ide');
    isoEnv.GEMINI_BIN = makeStub('gemini');
    for (const worker of ['claude', 'claude-code', 'anthropic', 'anthropic-agent', 'unknown-worker']) makeStub(worker);
    const hostEnv = {
      codex: { CODEX_THREAD_ID: 'fixture-codex-host' },
      agy: { ANTIGRAVITY_CONVERSATION_ID: 'fixture-agy-host' },
      claude: { AGENT_BRIDGE_CLIENT_KIND: 'claude', AGENT_BRIDGE_CLIENT_SESSION_ID: 'fixture-unsupported' },
      anthropic: { AGENT_BRIDGE_CLIENT_KIND: 'anthropic', AGENT_BRIDGE_CLIENT_SESSION_ID: 'fixture-unsupported' },
    };
    const readTrace = () => existsSync(trace)
      ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
      : [];
    const bridge = (args, host) => spawnSync(binary, args, {
      cwd: home, env: { ...isoEnv, ...hostEnv[host] }, encoding: 'utf8', timeout: 8000, windowsHide: true,
    });
    const success = (args, host) => {
      const result = bridge(args, host);
      assert.strictEqual(result.status, 0, result.stdout || result.stderr || String(result.error));
      const body = JSON.parse(result.stdout);
      assert.strictEqual(body.ok, true, result.stdout);
      return body.result.value;
    };
    const runtime = spawn(binary, ['server', 'run'], { cwd: home, stdio: 'ignore', windowsHide: true,
      env: { ...isoEnv, CODEX_THREAD_ID: 'runtime-host-marker', ANTIGRAVITY_CONVERSATION_ID: 'runtime-host-marker' } });
    const stopped = once(runtime, 'close');
    let owned = false;
    try {
      await poll(() => {
        const status = bridge(['server', 'status']);
        return (owned = status.status === 0 && JSON.parse(status.stdout).result.value.process_id === runtime.pid);
      }, 'isolated fixture Runtime did not start');
      for (const [host, worker] of [['codex', 'grok'], ['codex', 'pi'], ['agy', 'codex'], ['agy', 'grok'],
        ['agy', 'pi'], ['manual', 'codex']]) {
        const model = worker === 'pi' ? 'fixture/pi:low' : 'fixture-' + worker;
        const prompt = 'fixture ' + host + ' to ' + worker + ' & literal\nsecond line';
        const before = readTrace().length;
        const session = success(['create', '--worker', worker, '--cwd', cwd, '--model', model, '--prompt', prompt], host);
        let launch;
        try {
          assert.strictEqual(session.worker, worker);
          assert.strictEqual(session.client_kind ?? null, host === 'manual' ? null : host);
          // Windows create already waits for the native worker PID. Match that PID
          // before inspecting argv so a mangled prompt doesn't look like no launch.
          launch = await poll(() => readTrace().slice(before).find(entry => entry.worker === worker &&
            (process.platform === 'win32' ? entry.pid === session.process_id : entry.argv.includes(prompt))),
          () => {
            const rows = readTrace().slice(before).map(({ worker: name, pid, argv }) => ({ name, pid, argv }));
            const inspect = (args) => {
              const output = bridge(args, host);
              if (output.status !== 0) return { status: output.status, error: output.error?.code };
              return JSON.parse(output.stdout).result.value;
            };
            const status = inspect(['server', 'status']);
            const state = status.process_id === runtime.pid
              ? inspect(['show', '--session', session.session]) : {};
            const read = state.session === session.session
              ? inspect(['read', '--session', session.session, '--limit', '512']) : {};
            const pty = read.data_base64 ? Buffer.from(read.data_base64, 'base64').toString('utf8') : null;
            return 'no recorded ' + host + ' → ' + worker + ' subprocess: ' + JSON.stringify({
              expectedPid: session.process_id, rows, phase: state.phase, processId: state.process_id,
              exitCode: state.exit_code, error: state.error, pty,
            });
          });
          assert.strictEqual(launch.worker, worker);
          assert.strictEqual(realPath(launch.cwd), expectedCwd);
          assert.strictEqual(launch.argv.at(-1), prompt);
          assert.strictEqual(launch.argv[launch.argv.indexOf(worker === 'codex' ? '-m' : '--model') + 1], model);
          if (worker === 'codex') {
            assert.strictEqual(realPath(launch.argv[launch.argv.indexOf('-C') + 1]), expectedCwd);
          } else {
            assert.match(launch.argv[launch.argv.indexOf('--session-id') + 1], /^[a-f0-9-]{36}$/i);
          }
          if (worker !== 'grok') {
            assert.strictEqual(launch.marker, worker);
            assert.match(launch.session, /^[a-f0-9-]{36}$/i);
          }
          assert.strictEqual(launch.inheritedHost, false);
        } finally {
          assert.strictEqual(success(['close', '--session', session.session], host).accepted, true);
          if (launch) await poll(() => {
            try { process.kill(launch.pid, 0); return false; }
            catch (error) { if (error.code === 'ESRCH') return true; throw error; }
          }, 'owned synthetic Worker did not exit after close');
        }
      }
      // Change only a fixture help flag; the actual global configuration stays byte-identical.
      const config = join(isoEnv.CODEX_HOME, 'config.toml');
      mkdirSync(isoEnv.CODEX_HOME, { recursive: true });
      const configBytes = Buffer.from('# isolated fixture config\nmodel_reasoning_effort = "medium"\n');
      writeFileSync(config, configBytes);
      const deniedEffort = (worker, model, effort, allowHelp = false) => {
        const before = readTrace().length;
        const result = bridge(['create', '--worker', worker, '--cwd', cwd, '--model', model, '--effort', effort], 'agy');
        assert.strictEqual(result.error, undefined, String(result.error));
        assert.notStrictEqual(result.status, 0);
        assert.match(result.stderr + result.stdout, /effort|thinking|reasoning/i);
        const started = readTrace().slice(before);
        assert.ok(started.every(entry => allowHelp && entry.argv.every(arg => arg === '--help' || arg === '--version')),
          'denied effort must not launch the target Worker');
      };
      deniedEffort('pi', 'fixture/pi:low', 'high');
      deniedEffort('codex', 'fixture-codex', 'nonsense');
      deniedEffort('grok', 'fixture-grok', 'off', true);
      writeFileSync(grokEffort, 'help capability applies only to fixture');

      const discover = (override, worker = 'grok') => {
        const first = readTrace().length;
        const result = spawnSync(binary, ['doctor', '--worker', worker], {
          cwd: home, env: { ...isoEnv, ...hostEnv.agy, ...(override ? { [worker.toUpperCase() + '_BIN']: override } : {}) },
          encoding: 'utf8', timeout: 8000, windowsHide: true,
        });
        assert.strictEqual(result.error, undefined, String(result.error));
        const probes = readTrace().slice(first);
        assert.ok(probes.every(entry => entry.argv.length === 1 && !entry.inheritedHost &&
          ['--version', '--help'].includes(entry.argv[0])));
        if (!override) assert.equal(probes[0]?.argv[0], '--version');
        return result.stdout.split('\n').filter(line => line.trim().startsWith('{'))
          .map(line => JSON.parse(line)).find(entry => entry.worker_capabilities)
          .worker_capabilities;
      };
      assert.equal(discover(join(home, 'missing-grok')).availability, 'not_installed');
      writeFileSync(versionOverride, 'fixture without a version');
      assert.equal(discover().availability, 'unknown');
      rmSync(versionOverride);
      const capabilities = discover();
      assert.equal(capabilities.availability, 'available');
      assert.equal(capabilities.version, '1.10.0');
      assert.equal(capabilities.effort, 'available');
      assert.deepStrictEqual(capabilities.result,
        { completion_evidence: 'worker_hooks', output: 'terminal_only', quota: 'unknown' });
      assert.deepStrictEqual(discover(undefined, 'pi').result,
        { completion_evidence: 'pi_extension', output: 'pi_turn_transcript', quota: 'unknown' });


      const active = [];
      async function launchEffort(worker, model, effort, nativeEffort) {
        const before = readTrace().length;
        const prompt = 'fixture 中文 with spaces ' + worker + ' / ' + effort;
        const s = success(['create', '--worker', worker, '--cwd', cwd, '--model', model,
          '--effort', effort, '--prompt', prompt], 'agy');
        active.push(s.session);
        const actual = await poll(() => readTrace().slice(before).find(entry => entry.argv.includes(prompt)),
          'missing launched effort fixture');
        assert.strictEqual(actual.argv.at(-1), prompt);
        const probes = readTrace().slice(before).filter(entry => entry.argv.length === 1 &&
          ['--version', '--help'].includes(entry.argv[0]));
        assert.ok(probes.some(entry => entry.argv[0] === '--version'));
        assert.ok(probes.some(entry => entry.argv[0] === '--help'));
        assert.ok(probes.every(entry => !entry.inheritedHost), 'capability probe inherited host session markers');
        const value = flag => {
          assert.strictEqual(actual.argv.filter(arg => arg === flag).length, 1, 'expected exactly one ' + flag);
          return actual.argv[actual.argv.indexOf(flag) + 1];
        };
        assert.strictEqual(value(worker === 'codex' ? '-m' : '--model'), model);
        if (worker === 'codex') assert.strictEqual(value('-c'), 'model_reasoning_effort="' + nativeEffort + '"');
        if (worker === 'grok') assert.strictEqual(value('--effort'), nativeEffort);
        if (worker === 'pi') {
          if (model.endsWith(':' + nativeEffort)) assert.ok(!actual.argv.includes('--thinking'));
          else assert.strictEqual(value('--thinking'), nativeEffort);
        }
        const show = success(['show', '--session', s.session], 'agy');
        assert.deepStrictEqual({ model: show.launch.requested.model, effort: show.launch.requested.effort }, { model, effort });
        assert.deepStrictEqual({ model: show.launch.applied.model, effort: show.launch.applied.effort }, { model, effort: nativeEffort });
        assert.ok(show.launch.effective && typeof show.launch.effective === 'object');
        assert.equal(show.launch.effective.model ?? null, null);
        assert.equal(show.launch.effective.effort ?? null, null);
        return s.session;
      }
      try {
        const a = await launchEffort('codex', 'fixture-one', 'off', 'none');
        const b = await launchEffort('codex', 'fixture-two', 'high', 'high');
        assert.notStrictEqual(a, b);
        const live = success(['list'], 'agy').sessions.map(s => s.session);
        assert.ok(live.includes(a) && live.includes(b), 'distinct effort sessions must overlap');
        writeFileSync(versionOverride, '0.79.4');
        deniedEffort('pi', 'fixture/pi:max', 'max', true);
        const legacyModel = 'fixture/pi:max';
        const legacyPrompt = 'legacy suffix-only launch';
        const legacy = success(['create', '--worker', 'pi', '--cwd', cwd, '--model', legacyModel,
          '--prompt', legacyPrompt], 'agy').session;
        active.push(legacy);
        const legacyTrace = await poll(() => readTrace().find(entry => entry.argv.includes(legacyPrompt)),
          'missing Pi suffix-only launch');
        assert.ok(legacyTrace.argv.includes(legacyModel));
        assert.ok(!legacyTrace.argv.includes('--thinking'));
        assert.strictEqual(success(['close', '--session', legacy], 'agy').accepted, true);
        active.pop();
        const supported = await launchEffort('pi', 'fixture/pi:low', 'low', 'low');
        assert.strictEqual(success(['close', '--session', supported], 'agy').accepted, true);
        active.pop();
        rmSync(versionOverride);
        for (const [worker, model, effort, native] of [
          ['pi', 'fixture/pi', 'high', 'high'],
          ['grok', 'fixture-grok', 'off', 'none'],
        ]) {
          const id = await launchEffort(worker, model, effort, native);
          assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
          active.pop();
        }
        assert.deepStrictEqual(readFileSync(config), configBytes);
      } finally {
        for (const id of active) assert.strictEqual(success(['close', '--session', id], 'agy').accepted, true);
      }

      const agySample = '实测随机内容 ' + require('node:crypto').randomUUID();
      writeFileSync(join(cwd, 'agy-sample.txt'), agySample);
      const agyModel = 'fixture/agy-v1';
      const beginAgy = (prompt) => success(['create', '--worker', 'agy', '--cwd', cwd,
        '--prompt', prompt, '--model', agyModel, '--effort', 'low'], 'codex');
      const awaitAgy = (session) => {
        const state = success(['wait', '--session', session, '--for', 'exit',
          '--timeout-ms', '5000'], 'codex');
        assert.strictEqual(state.satisfied, true);
        assert.strictEqual(state.timed_out, false);
        assert.ok(Number.isInteger(state.exit_code), 'AGY process exit was not observed');
        return state;
      };
      const agyOutputArgs = (session) => ['output', '--session', session, '--turn', '1'];
      const agyDoctor = discover(undefined, 'agy');
      assert.equal(agyDoctor.availability, 'available');
      assert.equal(agyDoctor.headless, 'available');
      assert.notEqual(discover(join(home, 'missing-agy'), 'agy').availability, 'available');
      for (const variant of ['no-settings', 'no-json']) {
        writeFileSync(agyHelpVariant, variant);
        try {
          const before = readTrace().length;
          const denied = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', variant], 'codex');
          assert.strictEqual(denied.error, undefined, String(denied.error));
          assert.notStrictEqual(denied.status, 0);
          assert.match(denied.stderr + denied.stdout, /headless JSON launch capability/);
          assert.deepStrictEqual(readTrace().slice(before).map(entry => entry.argv), [['--version'], ['--help']]);
        } finally {
          rmSync(agyHelpVariant);
        }
      }
      const agyPrompt = 'read local file with 中文 spaces';
      const agy = beginAgy(agyPrompt);
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.includes(agyPrompt)),
          'AGY process did not start');
        assert.strictEqual(proc.worker, 'agy');
        assert.strictEqual(realPath(proc.cwd), expectedCwd);
        assert.strictEqual(proc.inheritedHost, false);
        assert.deepStrictEqual(proc.argv, ['--model', agyModel, '--effort', 'low',
          '--output-format', 'json', '--disable-slash-commands', '--no-server',
          '--settings', '{"agentMode":""}', '--print', agyPrompt]);
        assert.strictEqual(awaitAgy(agy.session).exit_code, 0);
        const report = success(agyOutputArgs(agy.session), 'codex');
        assert.strictEqual(report.session, agy.session);
        assert.strictEqual(report.source, 'agy_headless_json');
        assert.strictEqual(report.text, agySample);
        assert.strictEqual(readFileSync(join(cwd, 'agy-sample.txt'), 'utf8'), agySample);
        const launch = success(['show', '--session', agy.session], 'codex').launch;
        assert.strictEqual(launch.effective.model ?? null, null);
        assert.strictEqual(launch.effective.effort ?? null, null);
      } finally {
        assert.strictEqual(success(['close', '--session', agy.session], 'codex').accepted, true);
      }

      const failedAgy = beginAgy('fail AGY fixture');
      try {
        const state = awaitAgy(failedAgy.session);
        assert.notStrictEqual(state.exit_code, 0, 'ERROR envelope cannot pass on vendor exit 0');
        assert.strictEqual(state.outcome, 'process_failed');
        const absent = bridge(agyOutputArgs(failedAgy.session), 'codex');
        assert.notStrictEqual(absent.status, 0);
        assert.strictEqual(JSON.parse(absent.stdout).ok, false);
      } finally {
        success(['close', '--session', failedAgy.session], 'codex');
      }
      const canceledAgy = beginAgy('hold AGY fixture');
      let agyClosed = false;
      try {
        const proc = await poll(() => readTrace().find(entry => entry.argv.includes('hold AGY fixture')),
          'AGY cancellation fixture did not start');
        assert.strictEqual(success(['close', '--session', canceledAgy.session], 'codex').accepted, true);
        agyClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'AGY child remained after closing its owning session');
      } finally {
        if (!agyClosed) success(['close', '--session', canceledAgy.session], 'codex');
      }
      const traceBeforeInvalidModel = readTrace().length;
      const invalidModel = bridge(['create', '--worker', 'agy', '--cwd', cwd,
        '--prompt', agyPrompt, '--model', 'fixture agy 中文'], 'codex');
      assert.notStrictEqual(invalidModel.status, 0);
      assert.match(JSON.parse(invalidModel.stdout).error.message, /model contains unsupported characters/);
      assert.strictEqual(readTrace().length, traceBeforeInvalidModel);

      for (const host of ['agy', 'manual']) {
        const before = readTrace().length;
        const denied = bridge(['create', '--worker', 'agy', '--cwd', cwd, '--prompt', 'denied AGY'], host);
        assert.notStrictEqual(denied.status, 0);
        assert.strictEqual(readTrace().length, before);
      }

      const qoderCapabilities = discover(undefined, 'qoder');
      assert.equal(qoderCapabilities.availability, 'available');
      assert.equal(qoderCapabilities.version, '1.2.1');
      assert.equal(qoderCapabilities.headless, 'available');
      assert.equal(qoderCapabilities.effort, 'unsupported');
      assert.notEqual(discover(qoderIde, 'qoder').headless, 'available',
        'a matching version alone does not identify the standalone CLI');
      writeFileSync(versionOverride, '1.2.0');
      try {
        assert.notEqual(discover(undefined, 'qoder').headless, 'available',
          'an unsupported standalone version cannot advertise headless support');
      } finally {
        rmSync(versionOverride);
      }
      const beforeQoderMissing = readTrace().length;
      assert.equal(discover(join(home, 'missing-qoder'), 'qoder').availability, 'not_installed');
      assert.equal(readTrace().length, beforeQoderMissing, 'missing Qoder must not probe another Worker');

      const qoderModel = 'fixture-qoder-model';
      const qoderRooms = ['left', 'right'].map(side => join(home, 'Qoder project ' + side));
      const qoderSamples = qoderRooms.map(work => {
        mkdirSync(work);
        const value = 'Qoder 临时内容:' + require('node:crypto').randomUUID();
        writeFileSync(join(work, 'qoder-sample.txt'), value);
        return value;
      });
      const qoderArgs = work => ['create', '--worker', 'qoder', '--cwd', work];
      const startQoder = (prompt, model, work = qoderRooms[0]) => success([...qoderArgs(work),
        ...(model ? ['--model', model] : []), '--prompt', prompt], 'codex').session;
      const qoderOutput = session => ['output', '--session', session, '--turn', '1'];
      const assertNoQoderOutput = session => {
        const reply = bridge(qoderOutput(session), 'codex');
        assert.notStrictEqual(reply.status, 0);
        assert.strictEqual(JSON.parse(reply.stdout).ok, false);
      };
      const qoderWait = (session, ms) => success(['wait', '--session', session, '--for', 'exit',
        '--timeout-ms', String(ms)], 'codex');
      const closeQoder = session => {
        assert.strictEqual(success(['close', '--session', session], 'codex').accepted, true);
        assert(!success(['list'], 'codex').sessions.some(entry => entry.session === session));
      };
      const qoderInput = () => existsSync(qoderInputTrace) ? readFileSync(qoderInputTrace, 'utf8').split('\n')
        .filter(Boolean).map(line => JSON.parse(line)) : [];
      const qoderProcess = (before, prompt) => poll(() => {
        const pid = qoderInput().find(row => row.prompt === prompt)?.pid;
        return pid && readTrace().slice(before).find(entry => entry.worker === 'qoder' && entry.pid === pid);
      }, 'Qoder subprocess did not receive the literal stdin prompt');

      const qoderSessions = [];
      const qoderNativeIds = new Set();
      const beforeQoder = readTrace().length;
      try {
        for (const [index, work] of qoderRooms.entries()) {
          const model = index === 0 ? qoderModel : undefined;
          const prompt = 'Qoder concurrency ' + index + ' & literal 中文\nsecond line';
          const session = startQoder(prompt, model, work);
          qoderSessions.push(session);
          const proc = await qoderProcess(beforeQoder, prompt);
          assert.equal(realPath(proc.cwd), realPath(work));
          assert.strictEqual(proc.inheritedHost, false);
          const nativeId = proc.argv[proc.argv.indexOf('--session-id') + 1];
          assert.match(nativeId, /^[a-f0-9-]{36}$/i);
          assert(!qoderNativeIds.has(nativeId), 'simultaneous Qoder subprocesses must own separate native IDs');
          qoderNativeIds.add(nativeId);
          assert.deepStrictEqual(proc.argv, ['--print', '--input-format', 'text', '--output-format', 'stream-json',
            '--permission-mode', 'dont_ask', '--strict-mcp-config', '--setting-sources', '',
            '--no-session-persistence', '--session-id', nativeId, ...(model ? ['--model', model] : [])]);
          assertNoQoderOutput(session);
        }
        assert.notEqual(qoderSessions[0], qoderSessions[1]);
        writeFileSync(qoderRelease, 'ready');
        for (const [index, session] of qoderSessions.entries()) {
          const state = qoderWait(session, 5000);
          assert(state.satisfied && !state.timed_out && state.exit_code === 0);
          const report = success(qoderOutput(session), 'codex');
          assert.equal(report.session, session);
          assert.equal(report.source, 'qoder_headless_jsonl');
          assert.equal(report.text, qoderSamples[index]);
          assert.equal(report.eof, true);
          const { launch } = success(['show', '--session', session], 'codex');
          assert.equal(launch.requested.model ?? null, index === 0 ? qoderModel : null);
          assert.equal(launch.applied.model ?? null, index === 0 ? qoderModel : null);
          assert.equal(readFileSync(join(qoderRooms[index], 'qoder-sample.txt'), 'utf8'), qoderSamples[index]);
        }
      } finally {
        for (const session of qoderSessions) closeQoder(session);
      }
      for (const prompt of ['Qoder wrong session', 'Qoder foreign event', 'Qoder wrong approval mode',
        'Qoder runtime version changed', 'Qoder tool ended turn', 'Qoder truncated', 'Qoder refused', 'Qoder API failure', 'Qoder permission refused', 'Qoder incomplete', 'Qoder failed exit']) {
        const before = readTrace().length;
        const session = startQoder(prompt);
        try {
          await qoderProcess(before, prompt);
          const state = qoderWait(session, 5000);
          assert(state.satisfied && !state.timed_out && Number.isInteger(state.exit_code) && state.exit_code !== 0);
          assert.equal(state.outcome, 'process_failed');
          assertNoQoderOutput(session);
        } finally {
          closeQoder(session);
        }
      }

      const heldPrompt = 'Qoder fixture held before completion';
      const beforeQoderHeld = readTrace().length;
      const waitingQoder = startQoder(heldPrompt);
      let qoderClosed = false;
      try {
        const proc = await qoderProcess(beforeQoderHeld, heldPrompt);
        const state = qoderWait(waitingQoder, 250);
        assert(!state.satisfied && state.timed_out);
        assertNoQoderOutput(waitingQoder);
        closeQoder(waitingQoder);
        qoderClosed = true;
        await poll(() => {
          try { process.kill(proc.pid, 0); return false; }
          catch (error) { if (error.code === 'ESRCH') return true; throw error; }
        }, 'Qoder child remained after closing its owning session');
        assertNoQoderOutput(waitingQoder);
      } finally {
        if (!qoderClosed) closeQoder(waitingQoder);
      }
      assert(readTrace().slice(beforeQoder).every(entry => entry.worker === 'qoder'),
        'another fixture was probed or started instead of Qoder');
      const beforeQoderDenied = readTrace().length;
      for (const host of ['agy', 'manual']) {
        assert.notStrictEqual(bridge([...qoderArgs(qoderRooms[0]), '--prompt', 'do not run Qoder'], host).status, 0);
      }
      for (const extra of [['--always-approve'], ['--pi-policy', join(home, 'no-policy')],
        ['--effort', 'low'], ['--dangerously-bypass']]) {
        assert.notStrictEqual(bridge([...qoderArgs(qoderRooms[0]), '--prompt', 'do not run Qoder', ...extra], 'codex').status, 0);
      }
      assert.notStrictEqual(bridge([...qoderArgs(qoderRooms[0]), '--prompt', 'do not run Qoder',
        '--model', '--force'], 'codex').status, 0);
      assert.notStrictEqual(bridge(['terminal', '--worker', 'qoder', '--cwd', qoderRooms[0]], 'codex').status, 0);
      assert.equal(readTrace().length, beforeQoderDenied, 'denied Qoder host or option must not probe or launch');

      const permission = success(['create', '--worker', 'grok', '--cwd', cwd,
        '--prompt', permissionPrompt], 'agy').session;
      try {
        const waiting = success(['wait', '--session', permission, '--for', 'tui-idle',
          '--timeout-ms', '5000'], 'agy');
        assert.strictEqual(waiting.outcome, 'permission_waiting');
        assert.strictEqual(waiting.satisfied, false);
        const sendStage = (stage, event) => {
          writeFileSync(permissionStage, stage);
          return poll(() => existsSync(permissionTrace) &&
            readFileSync(permissionTrace, 'utf8').split('\n').includes(event), 'fixture did not emit ' + event);
        };
        await sendStage('unrelated', 'PostToolUse:other-2');
        assert.strictEqual(success(['show', '--session', permission], 'agy').outcome, 'permission_waiting');
        await sendStage('resolved', 'PostToolUse:permission-1');
        assert.notStrictEqual(success(['show', '--session', permission], 'agy').outcome, 'permission_waiting');
        await sendStage('stopped', 'Stop:permission-1');
        assert.strictEqual(success(['show', '--session', permission], 'agy').outcome, 'turn_completed');
        const ended = success(['wait', '--session', permission, '--for', 'tui-idle', '--timeout-ms', '5000'], 'agy');
        assert.strictEqual(ended.outcome, 'turn_completed');
      } finally {
        assert.strictEqual(success(['close', '--session', permission], 'agy').accepted, true);
      }

      const beforeRejected = readTrace();
      for (const [host, worker] of [
        ['codex', 'codex'], ['codex', 'unknown-worker'], ['agy', 'unknown-worker'],
        ['claude', 'pi'], ['anthropic', 'pi'],
        ...['claude', 'claude-code', 'anthropic', 'anthropic-agent', '@anthropic-ai/claude-code']
          .map(worker => ['agy', worker]),
      ]) {
        const result = bridge(['create', '--worker', worker, '--cwd', cwd], host);
        assert.strictEqual(result.error, undefined, String(result.error));
        assert.notStrictEqual(result.status, 0, host + ' → ' + worker + ' unexpectedly succeeded');
        assert.match(result.stderr + result.stdout, /worker|unsupported|not allowed|forbidden/i);
        assert.deepStrictEqual(readTrace(), beforeRejected, 'unexpected Worker/probe process for ' + worker);
      }
      const deniedTerminal = bridge(['terminal', '--worker', 'codex', '--cwd', cwd], 'codex');
      assert.strictEqual(deniedTerminal.error, undefined, String(deniedTerminal.error));
      assert.notStrictEqual(deniedTerminal.status, 0, 'forbidden terminal creation unexpectedly succeeded');
      assert.match(deniedTerminal.stderr + deniedTerminal.stdout, /worker|unsupported|not allowed|forbidden/i);
      assert.deepStrictEqual(success(['list']).sessions, []);
      assert.deepStrictEqual(readTrace(), beforeRejected, 'forbidden terminal must not launch or probe a Worker');
    } finally {
      if (owned) bridge(['server', 'stop']);
      await Promise.race([stopped, delay(2000)]);
      if (runtime.exitCode === null && runtime.signalCode === null) {
        runtime.kill();
        await stopped;
      }
      rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  await test('binary e2e: Pi extension + PTY Preparing tools redraw separates tool stalls from complete reports and owns cleanup', async () => {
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

  const failedChecksReport = 'FAIL: independent check failed\n' +
    Array.from({ length: 1200 }, (_, i) => `[${i}] 分页报告，要完整保留中文、编号与换行。\n`).join('') +
    'REPORT-END';
  assert(Buffer.byteLength(failedChecksReport, 'utf8') > 65536);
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
if (process.stdin.isTTY) process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  if (buf.includes('TOOL_SILENT')) {
    buf = buf.replace('TOOL_SILENT', '');
    emitExt('tool_execution_start', { toolCallId: 'call-e2e-1', toolName: 'bash' });
  }
  if (buf.includes('EXIT_NONZERO')) {
    clearInterval(timer);
    process.exit(7);
  }
  if (buf.includes('BEGIN_EMPTY')) {
    buf = buf.replace('BEGIN_EMPTY', '');
    emitExt('input', {});
    emitExt('agent_start', {});
  }
  if (buf.includes('SETTLE_EMPTY')) {
    buf = buf.replace('SETTLE_EMPTY', '');
    emitExt('agent_end', { messages: [{ role: 'assistant', content: [] }] });
    emitExt('agent_settled', { aborted: false });
  }
  if (buf.includes('FINISH')) {
    buf = buf.replace('FINISH', '');
    clearInterval(timer);
    emitExt('tool_execution_end', { toolCallId: 'call-e2e-1', toolName: 'bash', isError: false });
    emitExt('agent_end', {
      messages: [{ role: 'assistant', content: [{ type: 'text', text: ${JSON.stringify(failedChecksReport)} }] }],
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

  // These bytes steer the local fixture; they are not new prompts or submissions.
  const control = (id, signal) => runBridge(['write', '--session', id, '--data-base64',
    Buffer.from(signal, 'utf8').toString('base64')]);
  try {
    const owner = 'fixture-111-task-a';
    const created = runBridge(['create', '--worker', 'pi', '--cwd', repoDir, '--owner', owner]);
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
    assert.strictEqual(stalledVal.outcome, 'stalled');
    assert.strictEqual(stalledVal.timed_out, true, `stalled expected timed_out=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.stalled, true, `stalled expected stalled=true: ${JSON.stringify(stalledVal)}`);
    assert.strictEqual(stalledVal.wait_reason, 'stalled', `stalled expected wait_reason=stalled: ${JSON.stringify(stalledVal)}`);

    // 2. Trigger tool_execution_start(bash) while PTY keeps redrawing -> must report tool_silent without killing session.
    control(sessionId, 'TOOL_SILENT');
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
    control(sessionId, 'FINISH');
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

    assert.strictEqual(completed.result.value.outcome, 'turn_completed');
    const rawRead = runBridge(['read', '--session', sessionId, '--cursor', '0', '--limit', '65536']);
    assert(rawRead.result.value.next_cursor > 0, 'expected non-empty raw PTY bytes');
    assert(
      (rawRead.result.value.screen || '').includes('Preparing tools...'),
      `expected rendered screen to contain Preparing tools..., got: ${rawRead.result.value.screen}`
    );

    const reportTurn = completed.result.value.result_turn;
    assert.strictEqual(reportTurn, 1);
    const first = runBridge(['output', '--session', sessionId, '--turn', String(reportTurn)]).result.value;
    assert.strictEqual(first.session, sessionId);
    assert.strictEqual(first.eof, false);
    assert(first.next_offset > 0);

    const sibling = runBridge(['create', '--worker', 'pi', '--cwd', repoDir,
      '--owner', 'fixture-111-task-b']).result.value;
    const wrongSession = runBridge(['output', '--session', sibling.session, '--turn', String(first.turn)], true);
    assert.strictEqual(wrongSession.ok, false, 'unfinished sibling cannot supply task A report');
    const exportPath = join(workDir, 'paged-report.txt');
    const report = runBridge(['output', '--session', sessionId, '--turn', String(first.turn),
      '--out', exportPath]).result.value;
    assert.strictEqual(report.session, sessionId);
    assert.strictEqual(report.turn, first.turn);
    assert.strictEqual(report.truncated, false);
    assert.strictEqual(report.total_bytes, Buffer.byteLength(failedChecksReport));
    assert.strictEqual(readFileSync(exportPath, 'utf8'), failedChecksReport);
    const { setTimeout: delay } = require('node:timers/promises');
    runBridge(['send', '--session', sessionId, '--text', 'BEGIN_EMPTY']);
    for (let i = 0; i < 60; i++) {
      const restarted = runBridge(['show', '--session', sessionId]).result.value;
      if (restarted.phase === 'running' && restarted.result_turn == null) break;
      assert(i < 59, 'new Pi turn did not clear its old receipt');
      await delay(50);
    }
    control(sessionId, 'SETTLE_EMPTY');
    const empty = runBridge(['wait', '--session', sessionId, '--for', 'tui-idle',
      '--timeout-ms', '5000']).result.value;
    assert.strictEqual(empty.outcome, 'turn_completed');
    assert.strictEqual(empty.result_turn ?? null, null, 'an empty turn must not inherit the previous report');
    const historical = runBridge(['output', '--session', sessionId, '--turn', String(reportTurn)]).result.value;
    assert.strictEqual(historical.turn, reportTurn);
    assert.strictEqual(historical.text, first.text);

    // A fresh client can reconcile the original handle after losing its create response.
    const listed = runBridge(['list']).result.value.sessions;
    assert.deepStrictEqual(listed.filter(s => s.owner === owner).map(s => s.session), [sessionId]);
    const aPid = runBridge(['show', '--session', sessionId]).result.value.process_id;
    assert(Number.isInteger(aPid) && aPid > 0);
    assert.strictEqual(runBridge(['close', '--session', sessionId]).result.value.accepted, true);
    for (let i = 0; i < 60; i++) {
      try {
        process.kill(aPid, 0);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
        break;
      }
      assert(i < 59, 'owned task A process survived close');
      await delay(50);
    }
    assert.strictEqual(runBridge(['close', '--session', sessionId]).result.value.accepted, true);
    assert.strictEqual(runBridge(['show', '--session', sibling.session]).ok, true);
    control(sibling.session, 'EXIT_NONZERO');
    const exit = runBridge(['wait', '--session', sibling.session, '--for', 'exit',
      '--timeout-ms', '5000']).result.value;
    assert.strictEqual(exit.exit_code, 7);
    assert.strictEqual(exit.outcome, 'process_failed');
    runBridge(['close', '--session', sibling.session]);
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

  for (const worker of ['agy', 'qoder']) await test(worker + ' native probe requires explicit opt-in and a dedicated temporary directory', () => {
    const probe = join(root, 'scripts', worker + '-worker-probe.mjs');
    const call = (args) => spawnSync(process.execPath, [probe, ...args], {
      encoding: 'utf8', windowsHide: true,
    });
    const missingOptIn = call([]);
    assert.notStrictEqual(missingOptIn.status, 0);
    assert.match(missingOptIn.stderr, /--run-live/);
    const sharedTemp = call(['--run-live', process.execPath, process.execPath, tmpdir()]);
    assert.notStrictEqual(sharedTemp.status, 0);
    assert.match(sharedTemp.stderr, /Probe root must be below the system temp directory/);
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
